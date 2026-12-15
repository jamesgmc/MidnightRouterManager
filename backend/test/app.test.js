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
