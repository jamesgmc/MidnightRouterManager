const test = require('node:test');
const assert = require('node:assert/strict');
const createServer = require('../src/server');
const resources = require('../src/resources');

test('browser session protects reads and writes, expires on logout, and rejects other origins', async t => {
  const writes = [];
  const host = { physAddress: '02:01:02:03:04:05', stack: '1' };
  let closed = 0;
  const server = createServer({
    connect(password) {
      return {
        read: fn => fn({
          async get() {
            if (password !== 'sample') throw new Error('bad password');
            return { modelName: 'example' };
          },
        }),
        write: fn => fn({
          list: oid => oid === 'DEV2_HOST_ENTRY' ? [host] : [],
          set: (oid, fields) => {
            writes.push({ oid, fields });
            Object.assign(host, fields);
          },
        }),
        async logout() {
          await new Promise(resolve => setImmediate(resolve));
          closed++;
        },
      };
    },
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (url, data, headers) => fetch(base + url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(data),
  });
  assert.match(await (await fetch(base + '/')).text(), /Midnight Router Manager/);
  assert.equal((await fetch(base + '/.env')).status, 401);
  assert.equal((await fetch(base + '/api/device')).status, 401);
  assert.equal((await post('/auth/login', { password: 'incorrect' })).status, 401);
  const login = await post('/auth/login', { password: 'sample' });
  const setCookie = login.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly; SameSite=Strict/);
  assert.doesNotMatch(setCookie, /sample/);
  const headers = { cookie: setCookie.split(';')[0] };
  const read = () => fetch(base + '/api/device', { headers });
  assert.equal((await read()).status, 200);
  const body = { mac: '02:01:02:03:04:05', hostname: 'Media' };
  assert.equal((await post('/api/hosts/rename', body, { ...headers, origin: 'https://other.test' })).status, 403);
  assert.equal((await post('/api/hosts/rename', body, headers)).status, 200);
  assert.deepEqual(writes, [{ oid: 'DEV2_HOST_ENTRY', fields: { stack: '1', physAddress: '02:01:02:03:04:05', hostName: 'Media' } }]);
  await post('/auth/logout', {}, headers);
  assert.equal(closed, 1);
  assert.equal((await read()).status, 401);
  assert.equal((await post('/auth/login', { password: 'sample' })).status, 200);
  await server.shutdown();
  assert.equal(server.listening, false);
  assert.equal(closed, 2);
});

test('pausing drains browser requests, releases the router login and survives a reload', async t => {
  let signedIn = false;
  const started = Promise.withResolvers();
  const finishRead = Promise.withResolvers();
  let holdRead = false;
  let logoutCount = 0;
  const server = createServer({
    connect: () => ({
      read: fn => {
        signedIn = true;
        return fn({ get: async () => {
          if (holdRead) {
            started.resolve();
            await finishRead.promise;
          }
          return {};
        } });
      },
      logout: async () => {
        signedIn = false;
        logoutCount++;
      },
    }),
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { finishRead.resolve(); return server.shutdown(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const login = await fetch(base + '/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'sample' }),
  });
  const headers = { Cookie: login.headers.get('Set-Cookie').split(';')[0] };
  const request = (path, method = 'GET') => fetch(base + path, { headers, method });
  holdRead = true;
  const read = request('/api/device');
  await started.promise;
  const pause = request('/auth/pause', 'POST');
  let status;
  do {
    status = (await request('/api/unknown')).status;
  } while (status === 404);
  assert.equal(status, 409);
  assert.equal((await request('/api/device')).status, 409);
  assert.equal(logoutCount, 0);
  finishRead.resolve();
  assert.equal((await read).status, 200);
  assert.equal((await (await pause).json()).paused, true);
  assert.equal(signedIn, false);
  assert.equal(logoutCount, 1);
  const state = await (await request('/auth/session')).json();
  assert.equal(state.signedIn, true);
  assert.equal(state.paused, true);
  assert.equal((await (await request('/auth/resume', 'POST')).json()).paused, false);
  assert.equal((await request('/api/device')).status, 200);
  assert.equal(signedIn, true);
});

test('dashboard router reads do not scale with host count or fetch schedules and unused tables', async () => {
  async function queries(count) {
    const calls = [];
    const hosts = Array.from({ length: count }, (_, i) => ({ physAddress: String(i), active: '1' }));
    const result = await resources['/api/dashboard']({
      get(oid) { calls.push(oid); return {}; },
      list(oid) { calls.push(oid); return oid === 'DEV2_HOST_ENTRY' ? hosts : []; },
    });
    assert.equal(result.devices.length, count);
    return calls;
  }
  const calls = await queries(100);
  assert.deepEqual(calls, await queries(1));
  assert.ok(!calls.some(oid => /PARENTCONTROL|DEV2_PC_|DHCPV4_SERVER_POOL|_STATS$/.test(oid)));
});

test('dashboard joins by MAC, keeps offline reservations and distinguishes missing counters from zero', async () => {
  const records = {
    DEV2_FW_CHAIN: [{ name: 'ACCESSCTL_BLACK', stack: '1' }],
    DEV2_HOST_ENTRY: [{ physAddress: 'aa', hostName: 'Desk', active: '1', interfaceType: 'Ethernet' }],
    DEV2_DHCPV4_POOL_STATICADDR: [{ chaddr: 'BB', yiaddr: '192.168.1.50', enable: '1' }],
    DEV2_WIFI_APDEV_ASSOCDEV: [{ MACAddress: 'CC', active: '1', stack: '7', X_TP_HostName: 'Media' }],
    DEV2_WIFI_APDEV_ETHASSOCDEV: [{ MACAddress: 'AA', active: '1', stack: '8', X_TP_HostName: 'Office' }],
    DEV2_WIFI_APDEV_STATS: [{ stack: '7', bytesReceived: '0', bytesSent: '0' }],
    DEV2_WIFI_ASSOC_DEV: [
      { MACAddress: 'cc', signalStrength: '-60', stack: '3,1,0,0,0,0' },
      { MACAddress: 'dd', stack: '1,1,0,0,0,0' },
    ],
    DEV2_WIFI_AP: [
      { stack: '3,0,0,0,0,0', SSIDReference: 'Device.WiFi.SSID.4.' },
      { stack: '1,0,0,0,0,0', SSIDReference: 'Device.WiFi.SSID.1.' },
    ],
    DEV2_WIFI_SSID: [
      { stack: '4,0,0,0,0,0', lowerLayers: 'Device.WiFi.Radio.2.' },
      { stack: '1,0,0,0,0,0', lowerLayers: 'Device.WiFi.Radio.1.' },
    ],
    DEV2_WIFI_RADIO: [
      { stack: '1,0,0,0,0,0', operatingFrequencyBand: '2.4GHz' },
      { stack: '2,0,0,0,0,0', operatingFrequencyBand: '5GHz' },
    ],
    DEV2_IP_INTF: [{ X_TP_ServiceType: 'Internet', status: 'Up' }],
  };
  const result = await resources['/api/dashboard']({
    list: oid => records[oid] || [],
    get: () => ({ X_TP_EnableACL: '1', X_TP_ACLMode: '1' }),
    children: () => [{ X_TP_SourceMACAddress: 'AA' }],
  });
  assert.equal(result.devices.length, 4);
  assert.equal(result.devices[0].isBlackListed, true);
  assert.equal(result.devices[0].hostname, 'Office');
  assert.equal(result.devices[0].bytes, undefined);
  assert.equal(result.devices[1].reservation.ip, '192.168.1.50');
  assert.equal(result.devices[1].isOnline, false);
  assert.equal(result.devices[2].bytes, 0);
  assert.equal(result.devices[2].hostname, 'Media');
  assert.equal(result.devices[2].canRename, true);
  assert.equal(result.devices[2].signal, '-60');
  assert.equal(result.devices[2].wifiBand, '5GHz');
  assert.equal(result.devices[3].wifiBand, '2.4GHz');
  assert.equal(result.wanUp, true);
});

test('wired usage follows the LAN interface even on shared ports and excludes WAN and offline hosts', async () => {
  const records = {
    DEV2_HOST_ENTRY: [2, 2, 1, 5, 2, 3].map((id, i) => ({
      physAddress: 'mac' + i, interfaceType: 'Ethernet', active: i === 4 ? '0' : '1',
      X_TP_Layer2Interface: 'Device.Ethernet.Interface.' + id + '.',
    })),
    DEV2_ETH_INTF: [5, 1, 3, 2].map(id => ({
      stack: id + ',0,0,0,0,0', X_TP_IfNameAlias: 'LAN' + id, status: 'Up', upstream: id === 5 ? '1' : '0',
    })),
    DEV2_ETH_INTF_STATS: [2, 5, 1].map(id => ({
      stack: id + ',0,0,0,0,0', bytesReceived: '10000000000', bytesSent: String(id),
    })),
  };
  const { devices } = await resources['/api/dashboard']({
    list: oid => records[oid] || [],
    get: () => ({}),
  });
  const [a, b, single, wan, offline, missing] = devices;
  assert.deepEqual(a.port, { name: 'LAN2', devices: 2, bytes: 10000000002 });
  assert.deepEqual(b.port, a.port);
  assert.equal(a.bytes, undefined);
  assert.deepEqual(single.port, { name: 'LAN1', devices: 1, bytes: 10000000001 });
  assert.equal(wan.port, undefined);
  assert.equal(offline.port, undefined);
  assert.equal(missing.port.bytes, null);
});

test('dashboard uses router time and active device associations independently of port totals', async () => {
  const records = {
    DEV2_HOST_ENTRY: ['aa', 'bb', 'cc'].map(physAddress => ({
      physAddress, active: '1', interfaceType: 'Ethernet',
    })),
    DEV2_WIFI_APDEV_ETHASSOCDEV: [
      { active: '1', MACAddress: 'AA', associationTime: '2026-12-15T10:00:00+10:00' },
      { active: '0', MACAddress: 'BB', associationTime: '2026-12-15T10:00:00+10:00' },
      { active: '1', MACAddress: 'CC', associationTime: '2026-12-16T10:00:00+10:00' },
    ],
    DEV2_WIFI_APDEV_ASSOCDEV: [{ active: '1', MACAddress: 'DD', associationTime: '2026-12-15T01:45:00Z' }],
    DEV2_WIFI_ASSOC_DEV: [{ MACAddress: 'dd', associationTime: '2026-12-12T01:45:00Z' }],
  };
  const result = await resources['/api/dashboard']({
    list: oid => records[oid] || [],
    get: oid => ({ DEV2_TIME: { currentLocalTime: '2026-12-15T12:00:00+10:00' },
      DEV2_DEV_INFO: { upTime: '2534483' },
      DEV2_PROC_STATUS: { CPUUsage: '0' },
      DEV2_MEM_STATUS: { total: '249628', free: '68184' } })[oid] || {},
  });
  assert.equal(result.routerUptimeSeconds, 2534483);
  assert.equal(result.cpuLoadPercent, 0);
  assert.equal(result.memoryUsedPercent, 72);
  assert.deepEqual(result.devices.map(row => row.connectedSeconds), [7200, undefined, undefined, 900]);
});
