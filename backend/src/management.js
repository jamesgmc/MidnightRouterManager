const { isIPv4 } = require('node:net');
const { check, mac, label, flag, unique } = require('./validation');

const reservation = 'DEV2_DHCPV4_POOL_STATICADDR';
const rule = 'DEV2_FW_CHAIN_RULE';

function address(ip) {
  return ip.split('.').reduce((n, byte) => n * 256 + Number(byte), 0);
}

async function reserve(api, body) {
  const chaddr = mac(body.mac);
  const yiaddr = body.ip;
  const enable = flag(body.enabled === undefined ? true : body.enabled);
  check(typeof yiaddr === 'string' && isIPv4(yiaddr), 'Expected an IPv4 address');
  const pool = unique(await api.list('DEV2_DHCPV4_SERVER_POOL'), p => Number(p.X_TP_MainPool) === 1);
  const gateway = pool.IPRouters.split(',')[0];
  check(isIPv4(gateway) && isIPv4(pool.subnetMask), 'Unknown LAN subnet');
  const mask = address(pool.subnetMask);
  const ip = address(yiaddr);
  check((ip & mask) === (address(gateway) & mask) && (ip & ~mask) !== 0 && (ip | mask) !== -1
    && !pool.IPRouters.split(',').includes(yiaddr), 'Expected a usable LAN address');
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
  '/api/dhcp/reserve': reserve,
  '/api/dhcp/remove': async (api, body) => {
    const target = mac(body.mac);
    const row = unique(await api.list(reservation), r => r.chaddr.toUpperCase() === target);
    await api.remove(reservation, row.stack);
  },
  '/api/hosts/rename': async (api, body) => {
    const target = mac(body.mac);
    const hostName = label(body.hostname);
    const row = unique(await api.list('DEV2_HOST_ENTRY'), r => r.physAddress?.toUpperCase() === target);
    await api.set('DEV2_HOST_ENTRY', { stack: row.stack, hostName });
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
