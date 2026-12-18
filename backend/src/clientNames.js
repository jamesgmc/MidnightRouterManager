const wirelessClients = 'DEV2_WIFI_APDEV_ASSOCDEV';
const wiredClients = 'DEV2_WIFI_APDEV_ETHASSOCDEV';

function activeClientNames(wired, wireless) {
  const names = new Map();
  for (const [oid, rows] of [[wiredClients, wired], [wirelessClients, wireless]]) {
    for (const row of rows) {
      if (!row.MACAddress || !row.stack || Number(row.active) !== 1) continue;
      const mac = row.MACAddress.toUpperCase();
      const previous = names.get(mac);
      if (previous?.oid === oid &&
          (Date.parse(previous.row.associationTime) || 0) >= (Date.parse(row.associationTime) || 0)) continue;
      names.set(mac, { oid, row });
    }
  }
  return names;
}

module.exports = { wiredClients, wirelessClients, activeClientNames };
