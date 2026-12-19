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

async function addProfile(api, body, weekday = null, weekend = null) {
  const name = label(body.name);
  const level = levels.indexOf(body.level);
  check(level >= 0, 'Expected child, preteen, teen or adult');
  check(!(await api.list(profile)).some(row => row.name === name), 'Profile already exists');
  const { stack } = await api.add(profile, { name, filterLevel: level, status: 1 });
  if (!stack) throw new Error('Profile creation did not return a stack');
  const defaults = filters.map((field, i) => [field, Number(i < [7, 2, 1, 0][level])]);
  await api.set('DEV2_PC_FILTERCONTENT', { stack, ...Object.fromEntries(defaults) });
  await api.set('DEV2_PC_WEEKDAY', { stack, index: 31, ...limits(null, weekday) });
  await api.set('DEV2_PC_WEEKEND', { stack, index: 96, ...limits(null, weekend) });
  return stack;
}

async function deviceFields(api, deviceMac) {
  const host = unique(await api.list('DEV2_HOST_ENTRY'), row => row.physAddress?.toUpperCase() === deviceMac);
  return { deviceMac, entryName: host.hostName, clientType: host.X_TP_ClientType || 'Other' };
}

function toBedtime(hours) {
  if (hours === null) return null;
  check(Array.isArray(hours) && hours.length === 2 && hours.every(Number.isInteger)
    && hours[0] >= 0 && hours[0] < hours[1] && hours[1] < 1440,
  'Choose a start time before the end time on the same day.');
  return [hours[1], hours[0]];
}

async function setHours(api, body) {
  const deviceMac = mac(body.mac);
  const weekday = toBedtime(body.weekday);
  const weekend = toBedtime(body.weekend);
  const active = Boolean(weekday || weekend);
  const control = await api.get('DEV2_X_TP_PARENTCONTROL');
  const enable = active && !Number(control.enable);
  check(!enable || body.enableControls === true, 'Enable parental controls to apply internet hours.');

  // Recheck membership inside the serialized write so a stale dialog cannot affect another device.
  const profiles = await api.list(profile);
  const matches = [];
  for (const row of profiles) {
    const devices = await api.children(device, row.stack);
    if (devices.some(d => d.deviceMac?.toUpperCase() === deviceMac)) {
      check(devices.length === 1, 'Manage this shared profile in the router interface.');
      matches.push(row);
    }
  }
  check(matches.length <= 1 && (matches[0]?.name ?? null) === body.profile,
    'Profile assignment changed. Reopen internet hours.');
  if (matches.length) {
    const { stack } = matches[0];
    for (const [oid, bedtime] of [['DEV2_PC_WEEKDAY', weekday], ['DEV2_PC_WEEKEND', weekend]]) {
      const current = await api.get(oid, stack);
      await api.set(oid, { stack, index: current.index, ...limits(schedule(current).limitMinutes, bedtime) });
    }
  } else {
    check(active, 'Select weekdays or weekends.');
    const fields = await deviceFields(api, deviceMac);
    const name = 'MRM-' + deviceMac.replaceAll(':', '');
    const stack = await addProfile(api, { name, level: 'adult' }, weekday, weekend);
    await api.add(device, { pstack: stack, ...fields });
  }
  if (enable) await api.set('DEV2_X_TP_PARENTCONTROL', { enable: 1 });
  await api.save();
}

const writes = {
  '/api/parental/hours': setHours,
  '/api/parental/create': async (api, body) => {
    await addProfile(api, body);
    await api.save();
  },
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
      await api.add(device, { pstack: stack, ...await deviceFields(api, deviceMac) });
    } else {
      await api.remove(device, unique(rows, match).stack);
    }
    await api.save();
  },
};

module.exports = { read, writes };
