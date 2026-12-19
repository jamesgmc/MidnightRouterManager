const { isIPv4 } = require('node:net');
const { check, mac, label, flag, unique } = require('./validation');
const { wiredClients, wirelessClients, activeClientNames } = require('./clientNames');

const reservation = 'DEV2_DHCPV4_POOL_STATICADDR';
const rule = 'DEV2_FW_CHAIN_RULE';
const wifi = 'DEV2_ADT_WIFI_COMMON';

async function configureWifi(api, { band, network, enabled, password, ssid }) {
  check(['2.4GHz', '5GHz'].includes(band), 'Choose the 2.4 GHz or 5 GHz band');
  check(['primary', 'guest'].includes(network), 'Choose the main or guest network');
  const enable = enabled === undefined ? undefined : flag(enabled);
  check(enable !== undefined || password !== undefined || ssid !== undefined, 'Choose a setting to update');
  if (ssid !== undefined) {
    check(network === 'guest', 'Only guest networks can be renamed.');
    check(typeof ssid === 'string' && ssid.trim() && Buffer.byteLength(ssid) <= 32 &&
      !/[\x00-\x1f\x7f]/.test(ssid), 'Enter a nonblank network name of up to 32 UTF-8 bytes without control characters.');
  }
  if (password !== undefined) {
    check(typeof password === 'string' && password.length >= 8 && password.length <= 63 &&
      !/[^\x20-\x7e]/.test(password),
      'Use 8 to 63 printable ASCII characters for the Wi-Fi password');
  }
  const steering = await api.get('DEV2_WIFI_BANDSTEERING');
  check(Number(steering.enable) !== 1, 'Turn off Smart Connect in the router interface to edit each band separately.');
  const match = row => row.band === band;
  const row = unique(await api.list(wifi), match);
  const enableField = network + 'Enable';
  const modeField = network + 'ModeEnabled';
  const fields = { stack: row.stack };
  if (ssid !== undefined && row.guestSSID !== ssid) fields.guestSSID = ssid;
  if (enable !== undefined && Number(row[enableField]) !== enable) fields[enableField] = enable;
  if (password !== undefined) {
    const mode = row[modeField];
    check(mode === 'None' || /^WPA(?:-WPA2|2(?:-WPA3)?|3)?-Personal$/.test(mode),
      'Password changes require an open or WPA-Personal network.');
    if (mode === 'None') {
      fields[modeField] = 'WPA2-Personal';
      fields[network + 'WPAWPA2EncryptionMode'] = 'AES';
    }
    fields[network + 'PSK'] = password;
  }
  if (Object.keys(fields).length === 1) return;
  await api.set(wifi, fields);
  const updated = unique(await api.list(wifi), match);
  if ((enable !== undefined && Number(updated[enableField]) !== enable) ||
      (ssid !== undefined && updated.guestSSID !== ssid) ||
      (password !== undefined && updated[network + 'PSK'] !== password) ||
      (fields[modeField] && updated[modeField] !== fields[modeField])) {
    throw new Error('Router did not retain the Wi-Fi settings');
  }
}

function address(ip) {
  return ip.split('.').reduce((n, byte) => n * 256 + Number(byte), 0);
}

function dotted(n) {
  return [24, 16, 8, 0].map(shift => (n >>> shift) & 255).join('.');
}

async function reserve(api, body) {
  const chaddr = mac(body.mac);
  const yiaddr = body.ip;
  const enable = flag(body.enabled === undefined ? true : body.enabled);
  check(typeof yiaddr === 'string' && isIPv4(yiaddr), 'Expected an IPv4 address');
  const pool = unique(await api.list('DEV2_DHCPV4_SERVER_POOL'), p => Number(p.X_TP_MainPool) === 1);
  const routers = (pool.IPRouters || '').split(',').map(value => value.trim())
    .filter(value => value && value !== '0.0.0.0');
  // Some routers advertise 0.0.0.0 for the default gateway.
  const anchor = routers[0] || pool.minAddress;
  check(isIPv4(anchor) && anchor !== '0.0.0.0' && isIPv4(pool.subnetMask), 'Unknown LAN subnet');
  const mask = address(pool.subnetMask);
  const ip = address(yiaddr);
  const network = (address(anchor) & mask) >>> 0;
  const broadcast = (network | ~mask) >>> 0;
  const hosts = broadcast - network;
  check(mask !== 0 && (hosts & (hosts + 1)) === 0, 'Invalid LAN subnet mask');
  check(hosts > 1, 'This LAN subnet has no usable DHCP addresses.');
  if (!routers.length) {
    check(isIPv4(api.routerHost) && ((address(api.routerHost) & mask) >>> 0) === network,
      'Cannot verify the gateway. Set ROUTER_URI to the router’s LAN IPv4 address.');
  }
  check(yiaddr !== api.routerHost && !routers.includes(yiaddr),
    'This address belongs to the router. Choose another address.');
  const reason = ip === network ? 'This is the network address.'
    : ip === broadcast ? 'This is the broadcast address.'
    : 'This address is outside the LAN subnet.';
  check(ip > network && ip < broadcast,
    `${reason} Choose an unused address from ${dotted(network + 1)} to ${dotted(broadcast - 1)}, excluding the router.`);
  const entries = await api.list(reservation);
  const existing = entries.filter(row => row.chaddr.toUpperCase() === chaddr);
  check(!entries.some(row => row.yiaddr === yiaddr && !existing.includes(row)), 'IP already reserved');
  check(!(await api.list('DEV2_HOST_ENTRY')).some(row => Number(row.active) === 1 &&
    row.IPAddress === yiaddr && row.physAddress.toUpperCase() !== chaddr), 'IP in use by another host');
  if (existing.length) {
    const { stack } = unique(existing, () => true);
    await api.set(reservation, { stack, chaddr, yiaddr, enable });
  } else {
    await api.add(reservation, { pstack: pool.stack, chaddr, yiaddr, enable });
  }
}

async function blacklist(api, body) {
  const target = mac(body.mac);
  const blocked = flag(body.blocked);
  const chain = unique(await api.list('DEV2_FW_CHAIN'), row => row.name === 'ACCESSCTL_BLACK');
  const rules = await api.children(rule, chain.stack);
  const matches = rules.filter(row => row.X_TP_SourceMACAddress?.toUpperCase() === target);
  if (blocked && !matches.length) {
    await api.add(rule, {
      pstack: chain.stack, enable: 1, target: 'Drop', X_TP_RuleType: 2,
      X_TP_SourceType: 2, X_TP_SourceMACAddress: target, sourceIP: '',
      X_TP_RuleName: body.name === undefined ? target.replaceAll(':', '') : label(body.name),
    });
  } else if (!blocked && matches.length) {
    await api.remove(rule, unique(matches, () => true).stack);
  }
}

module.exports = {
  '/api/wifi/configure': configureWifi,
  '/api/dhcp/reserve': reserve,
  '/api/dhcp/remove': async (api, body) => {
    const target = mac(body.mac);
    const row = unique(await api.list(reservation), r => r.chaddr.toUpperCase() === target);
    await api.remove(reservation, row.stack);
  },
  '/api/hosts/rename': async (api, body) => {
    const target = mac(body.mac);
    const hostName = label(body.hostname);
    const wired = await api.list(wiredClients);
    const wireless = await api.list(wirelessClients);
    const client = activeClientNames(wired, wireless).get(target);
    const oid = client?.oid ?? 'DEV2_HOST_ENTRY';
    const field = client ? 'X_TP_HostName' : 'hostName';
    const macField = client ? 'MACAddress' : 'physAddress';
    const matchesDevice = row => row[macField]?.toUpperCase() === target;
    const row = client?.row ?? unique(await api.list(oid), matchesDevice);
    if (row[field] === hostName) return;
    // The router accepts host entries without physAddress but ignores the rename.
    const identity = client ? {} : { physAddress: row.physAddress };
    await api.set(oid, { stack: row.stack, ...identity, [field]: hostName });
    const updated = (await api.list(oid)).find(record => record.stack === row.stack && matchesDevice(record));
    if (updated?.[field] !== hostName) throw new Error('Router did not retain the hostname');
  },
  '/api/blacklist/device': blacklist,
  '/api/blacklist/enabled': async (api, body) => {
    const enabled = flag(body.enabled);
    const firewall = await api.get('DEV2_FIREWALL');
    check(Number(firewall.X_TP_ACLMode) === 1 || Number(firewall.X_TP_EnableACL) === 0,
      'Active allowlist must be changed in the router interface');
    await api.set('DEV2_FIREWALL', { X_TP_EnableACL: enabled, ...(enabled && { X_TP_ACLMode: 1 }) });
  },
};
