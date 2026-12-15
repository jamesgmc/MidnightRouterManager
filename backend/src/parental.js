const { check, flag, label, mac, unique } = require('./validation');

const profile = 'DEV2_PC_PROFILE';
const device = 'DEV2_PC_PROFILE_DEVICE';
const levels = ['child', 'preteen', 'teen', 'adult'];
const filters = ['adultContentEnable', 'socialNetworkingEnable', 'gamesEnable', 'mediaEnable',
  'onlineCommunicationEnable', 'payToSurfEnable', 'downLoadEnable'];

function schedule(row) {
  return {
    limitMinutes: Number(row.timeLimitEnable) ? Number(row.timeLimit) : null,
    bedtime: Number(row.bedTimeEnable) ? [Number(row.bedTimeBegin), Number(row.bedTimeEnd)] : null,
  };
}

async function read(api) {
  const control = await api.get('DEV2_X_TP_PARENTCONTROL');
  const profiles = [];
  for (const row of await api.list(profile)) {
    const devices = await api.children(device, row.stack);
    profiles.push({
      name: row.name, level: levels[row.filterLevel], paused: Number(row.status) === 0,
      devices: devices.map(d => ({ mac: d.deviceMac, name: d.entryName })),
      weekday: schedule(await api.get('DEV2_PC_WEEKDAY', row.stack)),
      weekend: schedule(await api.get('DEV2_PC_WEEKEND', row.stack)),
    });
  }
  return { enabled: Number(control.enable) === 1, profiles };
}

async function find(api, name) {
  check(typeof name === 'string' && name.trim(), 'Expected a profile name');
  return unique(await api.list(profile), row => row.name === name);
}

function limits(limitMinutes, bedtime) {
  check(limitMinutes === null || (Number.isInteger(limitMinutes) && limitMinutes > 0 && limitMinutes <= 1440),
    'Expected a daily limit in minutes or null');
  check(bedtime === null || (Array.isArray(bedtime) && bedtime.length === 2 && bedtime[0] !== bedtime[1]
    && bedtime.every(n => Number.isInteger(n) && n >= 0 && n < 1440)), 'Expected two minutes after midnight or null');
  return {
    timeLimitEnable: Number(limitMinutes !== null), timeLimit: limitMinutes ?? 120,
    bedTimeEnable: Number(bedtime !== null), bedTimeBegin: bedtime?.[0] ?? 1320, bedTimeEnd: bedtime?.[1] ?? 360,
  };
}

async function create(api, body) {
  const name = label(body.name);
  const level = levels.indexOf(body.level);
  check(level >= 0, 'Expected child, preteen, teen or adult');
  check(!(await api.list(profile)).some(row => row.name === name), 'Profile already exists');
  const { stack } = await api.add(profile, { name, filterLevel: level, status: 1 });
  if (!stack) throw new Error('Profile creation did not return a stack');
  const defaults = filters.map((field, i) => [field, Number(i < [7, 2, 1, 0][level])]);
  await api.set('DEV2_PC_FILTERCONTENT', { stack, ...Object.fromEntries(defaults) });
  await api.set('DEV2_PC_WEEKDAY', { stack, index: 31, ...limits(null, null) });
  await api.set('DEV2_PC_WEEKEND', { stack, index: 96, ...limits(null, null) });
  await api.save();
}

const writes = {
  '/api/parental/create': create,
  '/api/parental/remove': async (api, body) => {
    const { stack } = await find(api, body.name);
    await api.remove(profile, stack);
  },
  '/api/parental/pause': async (api, body) => {
    const status = 1 - flag(body.paused);
    const { stack } = await find(api, body.name);
    await api.set(profile, { stack, status });
  },
  '/api/parental/schedule': async (api, body) => {
    check(['weekday', 'weekend'].includes(body.period), 'Expected weekday or weekend');
    const settings = limits(body.limitMinutes, body.bedtime);
    const { stack } = await find(api, body.name);
    const oid = body.period === 'weekday' ? 'DEV2_PC_WEEKDAY' : 'DEV2_PC_WEEKEND';
    const { index } = await api.get(oid, stack);
    await api.set(oid, { stack, index, ...settings });
    await api.save();
  },
  '/api/parental/device': async (api, body) => {
    const deviceMac = mac(body.mac);
    const assigned = flag(body.assigned);
    const { stack } = await find(api, body.name);
    const rows = await api.children(device, stack);
    const match = row => row.deviceMac?.toUpperCase() === deviceMac;
    if (assigned) {
      check(!rows.some(match), 'Already assigned');
      const host = unique(await api.list('DEV2_HOST_ENTRY'), row => row.physAddress?.toUpperCase() === deviceMac);
      await api.add(device, { pstack: stack, deviceMac, entryName: host.hostName, clientType: host.X_TP_ClientType || 'Other' });
    } else {
      await api.remove(device, unique(rows, match).stack);
    }
    await api.save();
  },
};

module.exports = { read, writes };
