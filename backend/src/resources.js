const { wiredClients, wirelessClients, activeClientNames } = require('./clientNames');

function pick(row, fields) {
  return Object.fromEntries(fields.map(key => [key, row[key]]));
}

function dnsPair(value) {
  const [primary, secondary] = (value || '').split(',').map(address => address.trim());
  return {
    primaryDns: primary && primary !== '0.0.0.0' ? primary : null,
    secondaryDns: secondary && secondary !== '0.0.0.0' ? secondary : null,
  };
}

async function withCounters(api, object, stats, fields) {
  const rows = await api.list(object);
  if (!rows.length) return [];
  const counters = new Map((await api.list(stats)).map(row => [row.stack, row]));
  return rows.map(row => {
    const match = counters.get(row.stack);
    return {
      stack: row.stack,
      ...pick(row, fields),
      counters: match ? pick(match, [
        'bytesSent', 'bytesReceived', 'packetsSent', 'packetsReceived',
        'errorsSent', 'errorsReceived', 'retransCount', 'retryCount', 'failedRetransCount', 'multipleRetryCount',
      ]) : null,
    };
  });
}

async function blacklist(api) {
  const firewall = await api.get('DEV2_FIREWALL');
  const chains = await api.list('DEV2_FW_CHAIN');
  const chain = chains.find(row => row.name === 'ACCESSCTL_BLACK');
  const rules = chain ? await api.children('DEV2_FW_CHAIN_RULE', chain.stack) : [];
  return {
    blackListEnabled: Number(firewall.X_TP_EnableACL) === 1 && Number(firewall.X_TP_ACLMode) === 1,
    rules: rules.map(rule => ({
      name: rule.X_TP_RuleName, mac: rule.X_TP_SourceMACAddress, ip: rule.sourceIP,
    })),
  };
}

function leaseTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(part => String(part).padStart(2, '0')).join(':');
}

async function hosts(api, access) {
  const rows = await api.list('DEV2_HOST_ENTRY');
  const { blackListEnabled, rules } = access || await blacklist(api);
  const byMac = new Map(rules.filter(rule => rule.mac).map(rule => [rule.mac.toUpperCase(), rule]));
  const hosts = rows.map(row => {
    const rule = byMac.get(row.physAddress?.toUpperCase());
    const isOnline = Number(row.active) === 1;
    const seconds = Number(row.leaseTimeRemaining);
    return {
      mac: row.physAddress, hostname: row.hostName || '', ip: row.IPAddress,
      isOnline, isBlackListed: Boolean(rule), blackListName: rule?.name,
      connectionType: isOnline ? row.interfaceType : '-',
      ethernetId: isOnline && row.interfaceType === 'Ethernet'
        ? row.X_TP_Layer2Interface?.match(/^Device\.Ethernet\.Interface\.(\d+)\.?$/)?.[1]
        : undefined,
      lease: seconds === -1 ? 'Static' : 'Dynamic', leaseTime: leaseTime(seconds),
    };
  });
  hosts.sort((a, b) => a.hostname.localeCompare(b.hostname));
  return { blackListEnabled, hosts };
}

async function wifiClients(api) {
  const clients = await withCounters(api, wirelessClients, 'DEV2_WIFI_APDEV_STATS', [
    'MACAddress', 'X_TP_HostName', 'X_TP_IPAddress', 'active', 'operatingStandard',
    'signalStrength', 'noise', 'lastDataDownlinkRate', 'lastDataUplinkRate', 'associationTime',
  ]);
  return { clients };
}

async function wifiBands(api) {
  const radios = await api.list('DEV2_WIFI_RADIO');
  const ssids = await api.list('DEV2_WIFI_SSID');
  const accessPoints = await api.list('DEV2_WIFI_AP');
  const instance = row => row.stack?.split(',')[0];
  const radioBands = new Map(radios.map(row => [instance(row), row.operatingFrequencyBand]));
  const ssidBands = new Map(ssids.map(row => [
    instance(row), radioBands.get(row.lowerLayers?.match(/^Device\.WiFi\.Radio\.(\d+)\.?$/)?.[1]),
  ]));
  return new Map(accessPoints.map(row => [
    instance(row), ssidBands.get(row.SSIDReference?.match(/^Device\.WiFi\.SSID\.(\d+)\.?$/)?.[1]),
  ]));
}

// The firmware repeats a port's counters for each wired MAC behind it.
// Keep port usage separate from individually attributable Wi-Fi bytes.
async function attachEthernetUsage(api, devices) {
  const wired = [...devices.values()].filter(d => d.connectionType === 'Ethernet' && d.ethernetId);
  if (!wired.length) return;
  const { ports } = await module.exports['/api/ethernet'](api);
  for (const port of ports) {
    if (Number(port.upstream) !== 0 || port.status !== 'Up') continue;
    const id = port.stack.split(',')[0];
    const attached = wired.filter(d => d.ethernetId === id);
    const { bytesSent, bytesReceived } = port.counters || {};
    const total = /^\d+$/.test(bytesSent) && /^\d+$/.test(bytesReceived)
      ? Number(bytesSent) + Number(bytesReceived) : null;
    for (const host of attached) {
      host.port = { name: port.X_TP_IfNameAlias || port.name, devices: attached.length, bytes: total };
    }
  }
}

async function attachConnectionTimes(api, devices, wired, clients, associations) {
  const { currentLocalTime } = await api.get('DEV2_TIME');
  const now = Date.parse(currentLocalTime);
  // Use the router clock for both ends. Radio records can predate a reconnect.
  function apply(row, type) {
    const host = devices.get(row.MACAddress?.toUpperCase());
    if (!host?.isOnline || host.connectionType !== type) return;
    const seconds = Math.floor((now - Date.parse(row.associationTime)) / 1000);
    if (seconds >= 0 && seconds < (host.connectedSeconds ?? Infinity)) {
      host.connectedSeconds = seconds;
    }
  }
  for (const row of wired) if (Number(row.active) === 1) apply(row, 'Ethernet');
  for (const row of clients) if (Number(row.active) === 1) apply(row, 'Wi-Fi');
  for (const row of associations) apply(row, 'Wi-Fi');
}

async function readReservations(api) {
  return (await api.list('DEV2_DHCPV4_POOL_STATICADDR')).map(row => ({
    mac: row.chaddr, ip: row.yiaddr, enabled: Number(row.enable) === 1,
  }));
}

async function dashboard(api) {
  const access = await blacklist(api);
  const { hosts: rows } = await hosts(api, access);
  const reservations = await readReservations(api);
  const { clients } = await wifiClients(api);
  const wired = await api.list(wiredClients);
  const { associations } = await module.exports['/api/wifi/associations'](api);
  const bands = associations.length ? await wifiBands(api).catch(() => new Map()) : new Map();
  const devices = new Map();
  function device(mac) {
    const key = mac.toUpperCase();
    if (!devices.has(key)) devices.set(key, { mac: key, hostname: '', isOnline: false });
    return devices.get(key);
  }
  for (const row of rows) {
    if (row.mac) Object.assign(device(row.mac), row, { canRename: true });
  }
  for (const row of reservations) {
    if (row.mac) device(row.mac).reservation = row;
  }
  for (const row of access.rules) {
    if (row.mac) device(row.mac).isBlackListed = true;
  }
  for (const row of clients) {
    if (!row.MACAddress || !Number(row.active)) continue;
    const host = device(row.MACAddress);
    host.isOnline = true;
    host.hostname ||= row.X_TP_HostName;
    host.ip ||= row.X_TP_IPAddress;
    host.connectionType = 'Wi-Fi';
    if (row.counters) {
      const bytes = Number(row.counters.bytesSent) + Number(row.counters.bytesReceived);
      if (Number.isFinite(bytes)) host.bytes = (host.bytes || 0) + bytes;
    }
  }
  for (const row of associations) {
    if (!row.MACAddress) continue;
    const host = device(row.MACAddress);
    host.signal = row.signalStrength;
    host.wifiBand = bands.get(row.stack?.split(',')[0]);
    host.connectionType = 'Wi-Fi';
    host.isOnline = true;
    if (host.bytes == null && row.counters) {
      host.bytes = Number(row.counters.bytesSent) + Number(row.counters.bytesReceived);
    }
  }
  for (const [mac, { row }] of activeClientNames(wired, clients)) {
    const host = devices.get(mac);
    if (!host) continue;
    host.hostname = row.X_TP_HostName || host.hostname;
    host.canRename = true;
  }
  await attachEthernetUsage(api, devices);
  await attachConnectionTimes(api, devices, wired, clients, associations);
  const { upTime } = await api.get('DEV2_DEV_INFO');
  const { wanUp } = await module.exports['/api/internet'](api);
  const [processor, memory] = await Promise.allSettled(
    ['DEV2_PROC_STATUS', 'DEV2_MEM_STATUS'].map(async oid => api.get(oid)),
  );
  const { CPUUsage } = processor.value || {};
  const { total, free } = memory.value || {};
  const cpuLoadPercent = /^\d+$/.test(CPUUsage) && Number(CPUUsage) <= 100 ? Number(CPUUsage) : null;
  const memoryUsedPercent = /^\d+$/.test(total) && /^\d+$/.test(free)
    && Number(total) > 0 && Number(free) <= Number(total)
    ? Math.floor((Number(total) - Number(free)) / Number(total) * 100) : null;
  return { devices: [...devices.values()], wanUp, blackListEnabled: access.blackListEnabled,
    routerUptimeSeconds: /^\d+$/.test(upTime) ? Number(upTime) : null,
    cpuLoadPercent, memoryUsedPercent };
}

module.exports = {
  '/api/dashboard': dashboard,
  '/api/wan/status': async api => ({
    connections: (await api.list('DEV2_ADT_WAN'))
      .filter(row => Number(row.enable) === 1 && row.serviceType === 'Internet')
      .map(row => {
        const ipv4Enabled = Number(row.connIPv4Enabled) === 1;
        return {
          name: row.name,
          mac: row.MACAddr,
          ip: ipv4Enabled ? row.connIPv4Address : null,
          subnetMask: ipv4Enabled ? row.connIPv4SubnetMask : null,
          gateway: ipv4Enabled ? row.connIPv4Gateway : null,
          ...dnsPair(ipv4Enabled ? row.connIPv4DnsServer : ''),
          connectionType: row.connType,
          status: ipv4Enabled ? row.connStatusV4 : row.connStatusV6,
          uptimeSeconds: ipv4Enabled ? row.X_TP_Uptime : row.X_TP_UptimeV6,
        };
      }),
  }),
  '/api/internet': async api => {
    const links = (await api.list('DEV2_IP_INTF'))
      .filter(row => row.X_TP_ServiceType === 'Internet')
      .map(row => ({
        name: row.name, ipv4: row.status, ipv6: row.__statusV6, uptime: row.X_TP_Uptime,
      }));
    return { wanUp: links.some(row => row.ipv4 === 'Up' || row.ipv6 === 'Up'), links };
  },
  '/api/ipv4': async api => ({
    addresses: (await api.list('DEV2_IP_INTF_V4ADDR')).map(row => pick(row,
      ['stack', 'status', 'IPAddress', 'subnetMask', 'addressingType'])),
  }),
  '/api/dsl': async api => ({
    lines: (await api.list('DEV2_DSL_LINE')).map(row => pick(row, [
      'status', 'linkStatus', 'standardUsed', 'upstreamNoiseMargin', 'downstreamNoiseMargin',
      'upstreamAttenuation', 'downstreamAttenuation', 'upstreamMaxBitRate', 'downstreamMaxBitRate',
    ])),
    channels: (await api.list('DEV2_DSL_CHANNEL')).map(row => pick(row, [
      'status', 'upstreamCurrRate', 'downstreamCurrRate',
    ])),
  }),
  '/api/wifi/associations': async api => ({
    associations: await withCounters(api, 'DEV2_WIFI_ASSOC_DEV', 'DEV2_WIFI_ASSOC_DEV_STAT',
      ['MACAddress', 'signalStrength', 'noise', 'operatingStandard', 'associationTime']),
  }),
  '/api/getHosts': api => hosts(api),
  '/api/blacklist': blacklist,
  '/api/device': async api => ({
    device: pick(await api.get('DEV2_DEV_INFO'), [
      'manufacturer', 'modelName', 'hardwareVersion', 'softwareVersion', 'upTime',
    ]),
  }),
  '/api/wifi/radios': async api => ({
    radios: (await api.list('DEV2_WIFI_RADIO')).map(row => pick(row, [
      'name', 'status', 'operatingFrequencyBand', 'operatingStandards', 'channel',
      'currentOperatingChannelBandwidth', 'transmitPower',
    ])),
  }),
  '/api/wifi/networks': async api => ({
    smartConnect: Number((await api.get('DEV2_WIFI_BANDSTEERING')).enable) === 1,
    networks: (await api.list('DEV2_ADT_WIFI_COMMON')).map(row => ({
      band: row.band,
      primary: { ssid: row.primarySSID, enabled: Number(row.primaryEnable) === 1 },
      guest: { ssid: row.guestSSID, enabled: Number(row.guestEnable) === 1 },
    })),
  }),
  '/api/wifi/clients': wifiClients,
  '/api/hostPacketCounters': async api => {
    const { clients } = await wifiClients(api);
    return {
      devices: clients.map(row => ({
        mac: row.MACAddress, sentDataCount: row.counters?.packetsSent ?? null,
        receivedDataCount: row.counters?.packetsReceived ?? null,
      })),
    };
  },
  '/api/ethernet': async api => ({
    ports: await withCounters(api, 'DEV2_ETH_INTF', 'DEV2_ETH_INTF_STATS',
      ['name', 'X_TP_IfNameAlias', 'status', 'upstream', 'maxBitRate', 'duplexMode']),
  }),
  '/api/interfaces': async api => ({
    interfaces: await withCounters(api, 'DEV2_IP_INTF', 'DEV2_IP_INTF_STATS',
      ['name', 'status', 'IPv4Enable', 'IPv6Enable', 'X_TP_ServiceType', 'X_TP_Uptime']),
  }),
  '/api/dhcp': async api => ({
    pools: (await api.list('DEV2_DHCPV4_SERVER_POOL')).map(row => ({
      ...pick(row, ['status', 'minAddress', 'maxAddress', 'subnetMask', 'IPRouters', 'leaseTime']),
      ...dnsPair(row.DNSServers),
    })),
    reservations: await readReservations(api),
  }),
};
