const test = require('node:test');
const assert = require('node:assert/strict');
const createMonitor = require('../src/monitor');

const mac = '02:00:00:00:00:01';
const name = 'Example';

async function setup(t, token) {
  const calls = [];
  const rows = {
    DEV2_DHCPV4_SERVER_POOL: [{ stack: 'pool', X_TP_MainPool: '1', IPRouters: '192.168.1.1', subnetMask: '255.255.255.0' }],
    DEV2_DHCPV4_POOL_STATICADDR: [],
    DEV2_HOST_ENTRY: [{ stack: 'host', physAddress: mac, hostName: 'Laptop' }],
    DEV2_FW_CHAIN: [{ stack: 'chain', name: 'ACCESSCTL_BLACK' }],
    DEV2_PC_PROFILE: [],
  };
  const api = {
    list: oid => rows[oid],
    get: () => ({ X_TP_ACLMode: '1', index: '31' }),
    children: () => [],
    add: (oid, data) => { calls.push(['add', oid, data]); return { stack: 'created' }; },
    set: (oid, data) => calls.push(['set', oid, data]),
    remove: (oid, stack) => calls.push(['remove', oid, stack]),
    save: () => calls.push(['save']),
  };
  const server = require('../src/server')({ service: { write: fn => fn(api), read: fn => fn(api) }, token });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port + '/api/';
  async function post(path, body, auth = 'secret') {
    const response = await fetch(url + path, {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + auth },
    });
    return response.status;
  }
  return { calls, rows, api, post };
}

test('writes require explicit configuration, authorization and validated input', async t => {
  const disabled = await setup(t);
  assert.equal(await disabled.post('blacklist/enabled', { enabled: true }), 401);
  const { post, calls, api } = await setup(t, 'secret');
  assert.equal(await post('blacklist/enabled', { enabled: true }, 'wrong'), 401);
  assert.equal(await post('blacklist/enabled', { enabled: 'false' }), 400);
  assert.equal(await post('blacklist/device', { mac: 'bad', blocked: true }), 400);
  assert.equal(await post('dhcp/reserve', { mac, ip: '192.168.1.1' }), 400);
  assert.equal(await post('dhcp/reserve', { mac, ip: '192.168.2.2' }), 400);
  api.get = () => ({ X_TP_ACLMode: '0', X_TP_EnableACL: '1' });
  assert.equal(await post('blacklist/enabled', { enabled: true }), 400);
  assert.deepEqual(calls, []);
});

test('DHCP uses the pool subnet when the router reports an unspecified gateway', async t => {
  const { api, rows, calls, post } = await setup(t, 'secret');
  Object.assign(rows.DEV2_DHCPV4_SERVER_POOL[0], {
    IPRouters: '0.0.0.0', minAddress: '192.168.1.100', maxAddress: '192.168.1.199',
  });
  const ip = '192.168.1.125';
  assert.equal(await post('dhcp/reserve', { mac, ip }), 400);
  api.routerHost = '192.168.1.1';
  for (const invalid of [api.routerHost, '192.168.2.125', '0.0.0.5']) {
    assert.equal(await post('dhcp/reserve', { mac, ip: invalid }), 400);
  }
  assert.deepEqual(calls, []);
  assert.equal(await post('dhcp/reserve', { mac, ip }), 200);
  assert.equal(calls[0][2].yiaddr, ip);
});

test('DHCP errors identify excluded addresses and show the actual subnet range', async t => {
  const { api, rows, calls } = await setup(t, 'secret');
  const reserve = require('../src/management')['/api/dhcp/reserve'];
  Object.assign(rows.DEV2_DHCPV4_SERVER_POOL[0], {
    IPRouters: '192.168.1.129, 192.168.1.130', subnetMask: '255.255.255.128',
  });
  for (const [last, reason] of [[128, 'network address'], [255, 'broadcast address'],
    [127, 'outside the LAN subnet'], [129, 'belongs to the router'], [130, 'belongs to the router']]) {
    await assert.rejects(reserve(api, { mac, ip: '192.168.1.' + last }), error =>
      error.message.includes(reason) && (reason.includes('router') ||
        error.message.includes('192.168.1.129 to 192.168.1.254')));
  }
  assert.deepEqual(calls, []);
  const ip = '192.168.1.254';
  Object.assign(rows.DEV2_HOST_ENTRY[0], { active: '1', IPAddress: ip });
  await reserve(api, { mac, ip });
  assert.equal(calls[0][2].yiaddr, ip);
});

test('DHCP and hostname changes use router-resolved identifiers', async t => {
  const { post, calls, rows } = await setup(t, 'secret');
  const ip = '192.168.1.30';
  assert.equal(await post('dhcp/reserve', { mac, ip, stack: 'ignored' }), 200);
  assert.deepEqual(calls.pop(), ['add', 'DEV2_DHCPV4_POOL_STATICADDR',
    { chaddr: mac, yiaddr: ip, enable: 1, pstack: 'pool' }]);
  rows.DEV2_DHCPV4_POOL_STATICADDR.push({ chaddr: mac, yiaddr: ip, stack: 'reservation' });
  assert.equal(await post('dhcp/reserve', { mac, ip, enabled: false }), 200);
  assert.equal(calls.pop()[2].enable, 0);
  assert.equal(await post('dhcp/remove', { mac }), 200);
  assert.deepEqual(calls.pop(), ['remove', 'DEV2_DHCPV4_POOL_STATICADDR', 'reservation']);
  assert.equal(await post('hosts/rename', { mac, hostname: 'Desk' }), 200);
  assert.deepEqual(calls.pop(), ['set', 'DEV2_HOST_ENTRY', { stack: 'host', hostName: 'Desk' }]);
});

test('blacklist updates are independent of enforcement and do not retry errors', async t => {
  const { post, calls, api } = await setup(t, 'secret');
  assert.equal(await post('blacklist/device', { mac, blocked: true }), 200);
  assert.equal(calls.length, 1);
  assert.equal(calls.pop()[2].pstack, 'chain');
  api.children = () => [{ X_TP_SourceMACAddress: mac, stack: 'rule' }];
  assert.equal(await post('blacklist/device', { mac, blocked: false }), 200);
  assert.deepEqual(calls.pop(), ['remove', 'DEV2_FW_CHAIN_RULE', 'rule']);
  assert.equal(await post('blacklist/enabled', { enabled: true }), 200);
  assert.equal(calls.pop()[2].X_TP_EnableACL, 1);
  api.set = () => { calls.push('attempt'); throw new Error('failure'); };
  assert.equal(await post('blacklist/enabled', { enabled: false }), 502);
  assert.deepEqual(calls, ['attempt']);
});

test('parental profile creation, association, pause, scheduling and removal', async t => {
  const { post, calls, rows } = await setup(t, 'secret');
  assert.equal(await post('parental/create', { name, level: 'teen' }), 200);
  assert.equal(calls[1][2].adultContentEnable, 1);
  assert.equal(calls[1][2].gamesEnable, 0);
  assert.deepEqual(calls.at(-1), ['save']);
  rows.DEV2_PC_PROFILE.push({ name, stack: 'profile' });
  assert.equal(await post('parental/device', { name, mac, assigned: true }), 200);
  assert.equal(calls.at(-2)[2].deviceMac, mac);
  assert.equal(await post('parental/pause', { name, paused: true }), 200);
  assert.deepEqual(calls.at(-1)[2], { stack: 'profile', status: 0 });
  const settings = { name, period: 'weekday', limitMinutes: 120 };
  assert.equal(await post('parental/schedule', { ...settings, bedtime: [1440, 360] }), 400);
  assert.equal(await post('parental/schedule', { ...settings, bedtime: [1320, 360] }), 200);
  assert.equal(calls.at(-2)[2].bedTimeBegin, 1320);
  assert.equal(await post('parental/remove', { name }), 200);
  assert.deepEqual(calls.at(-1), ['remove', 'DEV2_PC_PROFILE', 'profile']);
});

test('sampling handles first reads, resets, device changes and signal thresholds', async () => {
  let now = 0;
  const monitor = createMonitor(() => now);
  const rows = {
    DEV2_IP_INTF: [{ name: 'wan', stack: '1' }],
    DEV2_IP_INTF_STATS: [{ stack: '1', bytesSent: '100', bytesReceived: '50' }],
    DEV2_HOST_ENTRY: [{ active: '1', physAddress: mac }],
    DEV2_WIFI_ASSOC_DEV: [{ MACAddress: mac, signalStrength: '-75' }],
  };
  const api = { list: oid => rows[oid] || [] };
  const bandwidth = monitor['/api/bandwidth'];
  assert.equal((await bandwidth(api)).interfaces[0].sentBps, null);
  now = 2000;
  Object.assign(rows.DEV2_IP_INTF_STATS[0], { bytesSent: '1100', bytesReceived: '0' });
  const sample = (await bandwidth(api)).interfaces[0];
  assert.equal(sample.sentBps, 4000);
  assert.equal(sample.receivedBps, null);
  const presence = monitor['/api/presence'];
  assert.equal((await presence(api)).joined.length, 0);
  rows.DEV2_HOST_ENTRY[0].active = '0';
  assert.equal((await presence(api)).left[0].mac, mac);
  rows.DEV2_HOST_ENTRY[0].active = '1';
  assert.equal((await presence(api)).joined[0].mac, mac);
  const alerts = monitor['/api/wifi/alerts'];
  assert.equal((await alerts(api, new URLSearchParams())).alerts.length, 1);
  assert.equal((await alerts(api, new URLSearchParams('threshold=-80'))).alerts.length, 0);
});
