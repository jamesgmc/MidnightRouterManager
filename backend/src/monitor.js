const resources = require('./resources');
const { InputError } = require('./validation');

function rate(current, previous, elapsed) {
  if (!elapsed || !/^\d+$/.test(current) || !/^\d+$/.test(previous)) return null;
  const delta = BigInt(current) - BigInt(previous);
  return delta < 0n ? null : Math.round(Number(delta) * 8000 / elapsed);
}

// Each server tracks its own previous sample. No background login or polling.
function createMonitor(now = () => performance.now()) {
  let previous;
  let present;
  return {
    '/api/bandwidth': async api => {
      const { interfaces } = await resources['/api/interfaces'](api);
      const { clients } = await resources['/api/wifi/clients'](api);
      const time = now();
      const elapsedMs = previous ? time - previous.time : null;
      const counters = new Map();
      function sample(id, row) {
        const old = previous?.counters.get(id);
        counters.set(id, row.counters);
        return {
          sentBps: rate(row.counters?.bytesSent, old?.bytesSent, elapsedMs),
          receivedBps: rate(row.counters?.bytesReceived, old?.bytesReceived, elapsedMs),
        };
      }
      const links = interfaces.map(row => ({
        name: row.name, ...sample('link:' + row.stack + ':' + row.name, row),
      }));
      const devices = clients.filter(row => Number(row.active) === 1).map(row => ({
        mac: row.MACAddress, ...sample('wifi:' + row.stack + ':' + row.MACAddress, row),
      }));
      previous = { time, counters };
      return { elapsedMs, interfaces: links, devices };
    },
    '/api/presence': async api => {
      const hosts = await api.list('DEV2_HOST_ENTRY');
      const online = new Map(hosts.filter(h => h.physAddress && Number(h.active) === 1)
        .map(h => [h.physAddress.toUpperCase(), { mac: h.physAddress, hostname: h.hostName, ip: h.IPAddress }]));
      const joined = present ? [...online].filter(([key]) => !present.has(key)).map(([, h]) => h) : [];
      const left = present ? [...present].filter(([key]) => !online.has(key)).map(([, h]) => h) : [];
      present = online;
      return { online: [...online.values()], joined, left };
    },
    '/api/wifi/alerts': async (api, params) => {
      const thresholdDbm = Number(params.get('threshold') ?? -70);
      if (!Number.isInteger(thresholdDbm) || thresholdDbm < -120 || thresholdDbm >= 0) {
        throw new InputError('threshold must be an integer from -120 to -1');
      }
      const { associations } = await resources['/api/wifi/associations'](api);
      const alerts = associations.filter(row => Number(row.signalStrength) < thresholdDbm)
        .map(row => ({ mac: row.MACAddress, signalDbm: Number(row.signalStrength) }));
      return { thresholdDbm, alerts };
    },
  };
}

module.exports = createMonitor;
