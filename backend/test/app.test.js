const test = require('node:test');
const assert = require('node:assert/strict');
const { createApi } = require('../src/app');
const routes = require('../src/resources');

test('HTTP routes only expose selected fields and never forward arbitrary operations', async t => {
  let calls = 0;
  const server = require('node:http').createServer(createApi({
    read(handler) {
      calls++;
      return handler({ get: async () => ({ modelName: 'test', serialNumber: 'private' }) });
    },
  }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  const response = await fetch(url + '/api/device');
  assert.deepEqual(await response.json(), { success: true, device: { modelName: 'test' } });
  assert.equal((await fetch(url + '/api/device', { method: 'POST' })).status, 405);
  assert.equal((await fetch(url + '/api/unknown')).status, 404);
  assert.equal(calls, 1);
  assert.equal((await fetch(url + '/api/dhcp')).status, 502);
});

test('hosts match blacklist rules by MAC and keep long leases', async () => {
  const result = await routes['/api/getHosts']({
    get: async () => ({ X_TP_EnableACL: '1', X_TP_ACLMode: '1' }),
    list: async oid => oid === 'DEV2_HOST_ENTRY'
      ? [{ hostName: 'test', physAddress: 'aa', leaseTimeRemaining: '90001', active: '1' }]
      : [{ name: 'ACCESSCTL_BLACK', stack: 'chain' }],
    children: async (oid, parent) => {
      assert.equal(parent, 'chain');
      return [{ X_TP_SourceMACAddress: 'AA', X_TP_RuleName: 'test' }];
    },
  });
  assert.equal(result.blackListEnabled, true);
  assert.equal(result.hosts[0].isBlackListed, true);
  assert.equal(result.hosts[0].leaseTime, '25:00:01');
});

test('counters match by stack even for reordered or missing records', async () => {
  const result = await routes['/api/hostPacketCounters']({
    list: async oid => oid.endsWith('_STATS')
      ? [{ stack: 'b', packetsSent: '42', packetsReceived: '9' }]
      : [{ stack: 'a', MACAddress: 'A' }, { stack: 'b', MACAddress: 'B' }],
  });
  assert.deepEqual(result.devices, [
    { mac: 'A', sentDataCount: null, receivedDataCount: null },
    { mac: 'B', sentDataCount: '42', receivedDataCount: '9' },
  ]);
});

test('router info reports LAN DNS separately from WAN DNS and excludes connection credentials', async () => {
  const records = {
    DEV2_DHCPV4_SERVER_POOL: [{ DNSServers: '192.0.2.53,0.0.0.0' }],
    DEV2_DHCPV4_POOL_STATICADDR: [],
    DEV2_ADT_WIFI_COMMON: [
      { band: '2.4GHz', primarySSID: 'Home', primaryEnable: '1', primaryPSK: 'private',
        guestSSID: 'Guest', guestEnable: '0', guestPSK: 'private' },
      { band: '5GHz', primarySSID: 'Home 5', primaryEnable: '0', guestSSID: 'Guest 5', guestEnable: '1' },
    ],
    DEV2_ADT_WAN: [
      { enable: '0', serviceType: 'Internet' },
      { enable: '1', serviceType: 'Unknown' },
      { enable: '1', serviceType: 'Internet', name: 'pppoe', connType: 'PPPoE',
        MACAddr: '02:00:00:00:00:01', connIPv4Enabled: '1', connStatusV4: 'Connected',
        connIPv4Address: '198.51.100.2', connIPv4SubnetMask: '255.255.255.255',
        connIPv4Gateway: '198.51.100.1', connIPv4DnsServer: '203.0.113.1, 203.0.113.2',
        X_TP_Uptime: '234567', PPPUserName: 'private', PPPPassword: 'private' },
    ],
  };
  const api = { list: oid => records[oid], get: () => ({ enable: '0' }) };
  const { pools: [pool] } = await routes['/api/dhcp'](api);
  assert.equal(pool.primaryDns, '192.0.2.53');
  assert.equal(pool.secondaryDns, null);
  assert.deepEqual((await routes['/api/wifi/networks'](api)).networks, [
    { band: '2.4GHz', primary: { ssid: 'Home', enabled: true }, guest: { ssid: 'Guest', enabled: false } },
    { band: '5GHz', primary: { ssid: 'Home 5', enabled: false }, guest: { ssid: 'Guest 5', enabled: true } },
  ]);
  assert.deepEqual((await routes['/api/wan/status'](api)).connections, [{
    name: 'pppoe', mac: '02:00:00:00:00:01', ip: '198.51.100.2', subnetMask: '255.255.255.255',
    gateway: '198.51.100.1', primaryDns: '203.0.113.1', secondaryDns: '203.0.113.2',
    connectionType: 'PPPoE', status: 'Connected', uptimeSeconds: '234567',
  }]);
});
