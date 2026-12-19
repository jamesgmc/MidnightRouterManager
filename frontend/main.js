const $ = id => document.getElementById(id);
const paths = {
  lock:'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3',
  eye:'M2 12Q12 -3 22 12Q12 27 2 12Z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  arrow:'M3 12h17m-6-6 6 6-6 6', close:'M6 6l12 12 M6 18 18 6',
  shield:'M12 2 3 6v5q0 7 9 11 9-4 9-11V6z M8 12l3 3 5-6',
  devices:'M12 17H2V4h18v3 M7 17v3m-3 0h8 M15 10h7v11h-7z',
  info:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 11v6m0-10v.5',
  exit:'M10 4H3v16h7 M9 12h13m-5-5 5 5-5 5',
  refresh:'M20 4v6h-6 M4 20v-6h6 M20 10A8.4 8.4 0 0 0 4 9 M4 14a8.4 8.4 0 0 0 16 1',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0 M15 15l6 6',
  edit:'M4 16 17 3l4 4L8 20l-5 1z M14 6l4 4',
  clock:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 6v6l4 2',
  wifi:'M2 8Q12 0 22 8M5 12q7-6 14 0M8 16q4-4 8 0M12 20h.1',
  ethernet:'M3 5h18v14H3z M7 19v-5h10v5M8 5v4m4-4v4m4-4v4',
  globe:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2Q3 12 12 22Q21 12 12 2',
  phone:'M6 2h12v20H6z M11 18h2',
  laptop:'M4 17V5h16v12M2 17h20l-2 3H4z',
  tv:'M2 4h20v13H2z M8 21h8m-4-4v4',
  box:'M12 2 3 7v10l9 5 9-5V7z M3 7l9 5 9-5M12 12v10',
  ban:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M5 5l14 14',
  pin:'M8 3h8l-1 8 4 4H5l4-4zM12 15v7',
};
const icon = (name, cls='') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true" stroke="currentColor" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
document.querySelectorAll('[data-icon]').forEach(i => i.outerHTML = icon(i.dataset.icon));
const esc = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const bytes = n => {
  if (n == null || !Number.isFinite(+n)) return '\u2014';
  const i = Math.min(4,Math.floor(Math.log(Math.max(1,n))/Math.log(1024)));
  return (+n / 1024**i).toFixed(i ? 1 : 0) + ' ' + ['B','KiB','MiB','GiB','TiB'][i];
};
let data, filter='all', sort='isOnline', order=-1, page='devices', edit;
let busy=false, loading=false, timer;
let paused=false, switchingUpdates=false;

async function request(path, body) {
  const response = await fetch(path, body === undefined ? {} : {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
  });
  const result = await response.json();
  if (response.status === 401 && path.startsWith('/api/')) location.reload();
  if (response.status === 409 && result.paused) updatePause(true);
  if (!response.ok) throw new Error(result.error || 'Request failed');
  return result;
}

function notice(message, bad=false) {
  clearTimeout(timer);
  $('notice').hidden = !message;
  $('notice').classList.toggle('bad',bad);
  $('notice').textContent = message;
  timer = setTimeout(() => $('notice').hidden=true,bad?10000:5000);
}

function kind(name) {
  if (/phone|pixel|galaxy|ipad|android/i.test(name)) return 'phone';
  if (/laptop|macbook|desktop|pc-|thinkpad/i.test(name)) return 'laptop';
  if (/tv|cast|roku/i.test(name)) return 'tv';
  return 'box';
}

const usage = device => device.port?.bytes ?? device.bytes;
function renderPerformance({routerUptimeSeconds, cpuLoadPercent, memoryUsedPercent}) {
  const missing = '\u2014';
  const formatPercent = value => value == null ? missing : value+'%';
  const seconds = routerUptimeSeconds;
  const clock = seconds == null ? missing : [Math.floor(seconds/3600)%24,Math.floor(seconds/60)%60,seconds%60]
    .map(part=>String(part).padStart(2,'0')).join(':');
  const days = Math.floor(seconds/86400);
  $('uptime').textContent = 'System Up Time '+(days ? days+(days===1?' day ':' days ')+clock : clock);
  $('cpu-load').textContent = formatPercent(cpuLoadPercent);
  $('memory-used').textContent = formatPercent(memoryUsedPercent);
  $('heading-performance').hidden = $('uptime').hidden = false;
}

function duration(seconds) {
  if (seconds == null || !Number.isFinite(+seconds)) return '\u2014';
  if (seconds < 60) return seconds+'s';
  const minutes = Math.floor(seconds/60);
  const hours = Math.floor(minutes/60);
  return (hours >= 24 ? Math.floor(hours/24)+'d ' : '') +
    (hours ? hours%24+'h ' : '') + minutes%60+'m';
}

let hoursRequest, hoursCheckedAt=0, hoursIndex;

function showHoursStatus() {
  for (const button of document.querySelectorAll('#rows .hours')) {
    const d=data.devices[button.closest('tr').dataset.id];
    const matches=hoursIndex?.byMac.get(d.mac.toUpperCase()) || [];
    const scheduled=matches.some(p=>p.weekday.bedtime || p.weekend.bedtime);
    const status=hoursIndex===undefined?'Checking…':hoursIndex===null?'Unknown':
      !scheduled?'Off':hoursIndex.enabled?'On':'Inactive';
    button.querySelector('span').textContent=status;
    button.classList.toggle('on',status==='On');
    button.title=status==='Inactive'?'Schedule saved. Router parental controls are off.':
      status==='Unknown'?'Could not read schedules. Click to retry.':'Edit internet hours';
    button.setAttribute('aria-label','Internet hours for '+(d.hostname || d.mac)+', '+status);
  }
}

function resetHours() {
  hoursRequest=hoursIndex=undefined;
  hoursCheckedAt=0;
}

function loadHours(retry=false) {
  if (hoursRequest) return hoursRequest;
  if (Date.now()-hoursCheckedAt<300000 && (hoursIndex || !retry)) return Promise.resolve(hoursIndex);
  const pending=request('/api/parental').then(({enabled,profiles})=>{
    const byMac=new Map();
    for (const profile of profiles) {
      for (const item of profile.devices) {
        const key=item.mac?.toUpperCase();
        if (!byMac.has(key)) byMac.set(key,[]);
        byMac.get(key).push(profile);
      }
    }
    const index={enabled,byMac};
    if (hoursRequest===pending) hoursIndex=index;
    return index;
  }).catch(error=>{
    if (hoursRequest===pending) hoursIndex=null;
    throw error;
  }).finally(()=>{
    if (hoursRequest!==pending) return;
    hoursRequest=undefined;
    hoursCheckedAt=Date.now();
    showHoursStatus();
  });
  hoursRequest=pending;
  return pending;
}

function render() {
  if (!data) return;
  const {devices,blackListEnabled,wanUp} = data;
  $('enabled').checked = blackListEnabled;
  const locked = busy || paused || switchingUpdates;
  $('enabled').disabled = locked;
  const online = devices.filter(d => d.isOnline).length;
  const listed = devices.filter(d => d.isBlackListed).length;
  $('metrics').innerHTML = [
    ['globe',wanUp?'Online':'Down','Internet link'],
    ['devices',online+' / '+devices.length,'Devices online'],
    ['pin',devices.filter(d=>d.reservation?.enabled).length,'Reserved IPs'],
    ['ban',listed,blackListEnabled?'Blacklisted':'Listed (inactive)'],
  ].map(([i,v,label])=>`<div class="metric">${icon(i)}<div><strong>${v}</strong><span>${label}</span></div></div>`).join('');
  const term = $('search').value.toLowerCase().trim();
  const rows = devices.filter(d =>
    (filter==='all' || (filter==='blocked' ? d.isBlackListed : d.isOnline===(filter==='online'))) &&
    [d.hostname,d.ip,d.mac,d.reservation?.ip].some(value=>String(value||'').toLowerCase().includes(term)));
  const compare = (a,b) => String(a??'').localeCompare(String(b??''),undefined,{numeric:true,sensitivity:'base'});
  rows.sort((a,b) => {
    if (sort==='bytes') {
      if ((usage(a)==null)!==(usage(b)==null)) return usage(a)==null?1:-1;
      return order*(usage(a)-usage(b)) || compare(a.hostname,b.hostname);
    }
    return order*compare(a[sort],b[sort]) || compare(a.hostname,b.hostname);
  });
  document.querySelectorAll('[data-sort]').forEach(btn => btn.className=btn.dataset.sort===sort?(order>0?'asc':'desc'):'');
  $('count').textContent = rows.length+' of '+devices.length+' devices';
  $('rows').innerHTML = rows.map(d => {
    const name = esc(d.hostname || 'Unnamed device');
    const fixed = d.reservation?.enabled;
    const ip = esc(assignmentAddress(d) || 'Set address');
    const link = d.port?.name || d.connectionType;
    const scope = d.port?.devices > 1 ? 'Shared port ('+d.port.devices+')' : 'Port total';
    const current = fixed && d.ip && d.ip!==d.reservation.ip ? ' / Now '+esc(d.ip) : '';
    return `<tr data-id="${devices.indexOf(d)}">
      <td>${icon(kind(d.hostname),'kind')}<button data-edit="hostname" title="${name}" ${d.canRename && !locked?'':'disabled'}><span>${name}</span>${d.canRename?icon('edit'):''}</button></td>
      <td><span class="status ${d.isOnline?'online':''}">${d.isOnline?'Online':'Offline'}</span>${d.connectedSeconds != null ? '<small title="Time connected to the router">For '+duration(d.connectedSeconds)+'</small>' : ''}</td>
      <td><button class="ip" data-edit="ip" aria-label="Edit IP for ${name}" ${locked?'disabled':''}><span>${ip} ${icon('edit')}</span><small class="${fixed?'fixed':''}">${fixed?'Reserved':d.lease==='Static'?'Static':'Dynamic'}${current}</small></button></td>
      <td class="mono">${esc(d.mac)}</td>
      <td class="link">${!d.isOnline?'&mdash;':link==='Wi-Fi'
        ? icon('wifi')+esc(d.wifiBand?.replace('GHz',' GHz') || 'Wi-Fi')+(d.signal?'<small>'+esc(d.signal)+' dBm</small>':'')
        : icon('ethernet')+esc(link||'Other')}</td>
      <td>${bytes(usage(d))}${d.port ? '<small>'+scope+'</small>' : ''}</td>
      <td><input type="checkbox" aria-label="Block ${name}" title="${blackListEnabled?'Block device':'Edit list. Enforcement is off.'}" ${d.isBlackListed?'checked':''} ${locked?'disabled':''}></td>
      <td><button class="hours" data-edit="hours" ${locked?'disabled':''}>${icon('clock')}<span></span></button></td>
    </tr>`;
  }).join('') || '<tr><td class="empty" colspan="8">No matching devices</td></tr>';
  showHoursStatus();
}

let wifiNetworks = [];
async function info(id) {
  const [{device:d},{radios},{pools},{interfaces},{networks,smartConnect},{connections}] = await Promise.all(
    ['device','wifi/radios','dhcp','interfaces','wifi/networks','wan/status']
      .map(path=>request('/api/'+path)));
  if (id!==revision) return;
  wifiNetworks = networks;
  function renderRows(rows) {
    return rows.map(([k,v])=>`<div><span>${esc(k)}</span><b>${esc(v||'-')}</b></div>`).join('');
  }
  function card(symbol,title,rows,content='') {
    return `<article><h2>${icon(symbol)}${esc(title)}</h2>${renderRows(rows)}${content}</article>`;
  }
  function editNetwork(type,index) {
    const band = networks[index].band;
    return `<button type="button" class="wifi-edit" data-wifi="${type}" data-index="${index}">Edit ${esc(band)} settings</button>`;
  }
  const smartConnectNote = '<p>Smart Connect manages both bands in the router interface.</p>';
  function networkCard(type,title) {
    const bands = networks.map(({band,[type]:network},index)=>{
      const radio = type==='primary' && radios.find(row=>row.operatingFrequencyBand===band);
      const rows = [['SSID',network.ssid],['Status',network.enabled?'Enabled':'Disabled']];
      if (radio) rows.push(['Radio status',radio.status],['Channel',radio.channel],
        ['Channel width',radio.currentOperatingChannelBandwidth]);
      return `<section class="wifi-band"><h3>${esc(band)}</h3>
        ${renderRows(rows)}
        ${smartConnect?'':editNetwork(type,index)}
      </section>`;
    }).join('');
    return bands ? card('wifi',title,[],bands+(smartConnect?smartConnectNote:'')) : '';
  }
  const trafficRows = interfaces.filter(r=>r.status==='Up' && r.X_TP_ServiceType==='Internet').flatMap(r=>[
    [r.name,'Connected'],['Received',bytes(r.counters?.bytesReceived)],['Sent',bytes(r.counters?.bytesSent)]
  ]).concat(pools.flatMap(p=>[['Gateway',p.IPRouters],['DHCP pool',p.minAddress+' - '+p.maxAddress]]));
  const dnsRows = pools.length?pools.flatMap(pool=>[
    ...(pools.length>1?[['DHCP pool',pool.minAddress+' – '+pool.maxAddress]]:[]),
    ['Primary DNS',pool.primaryDns || 'Not set'],
    ['Secondary DNS',pool.secondaryDns || 'Not set'],
  ]):[['DHCP pools','None reported']];
  $('details').innerHTML = [
    card('info','Router', [['Model',d.modelName],['Hardware',d.hardwareVersion],['Firmware',d.softwareVersion],
      ['Uptime',duration(d.upTime)]],
      `<section class="router-section"><h3>Internet traffic</h3>${renderRows(trafficRows)}</section>
       <section class="router-section"><h3>DHCP DNS settings</h3>${renderRows(dnsRows)}</section>`),
    ...(connections.length?connections.map(wan=>card('globe','WAN connection',[
      ['Interface name',wan.name],['MAC address',wan.mac],['IPv4 address',wan.ip],
      ['Subnet mask',wan.subnetMask],['Default gateway',wan.gateway],
      ['Primary DNS',wan.primaryDns],['Secondary DNS',wan.secondaryDns],
      ['Connection type',wan.connectionType],['Status',wan.status],['Uptime',duration(wan.uptimeSeconds)],
    ])):[card('globe','WAN connection',[['Status','No internet connection configured']])]),
    networkCard('primary','Wi-Fi radios'),
    networkCard('guest','Guest network'),
  ].join('');
  updateWifiControls();
}

let revision=0;
function updateWifiControls() {
  for (const button of document.querySelectorAll('[data-wifi]')) button.disabled=paused || switchingUpdates || busy;
}

function updatePause(value) {
  paused=value;
  $('pause').textContent=paused?'Resume updates':'Pause updates';
  $('pause').disabled=switchingUpdates || busy;
  $('refresh').disabled=paused || switchingUpdates || loading;
  if (switchingUpdates) $('updated').textContent=paused?'Resuming updates…':'Pausing updates…';
  else if (paused) $('updated').textContent='Updates paused. Resume after signing out of the router.';
  render();
  updateWifiControls();
}

async function refresh() {
  if (paused || switchingUpdates || busy) return;
  const id=++revision;
  loading=true;
  $('refresh').disabled=true;
  try {
    if (page==='devices') {
      const result = await request('/api/dashboard');
      if (id!==revision) return;
      data=result;
      renderPerformance(result);
      render();
      // Schedule reads can be slow. Show the device table before starting them.
      if (!paused && !switchingUpdates) loadHours().catch(()=>{});
    } else await info(id);
    if (id===revision && !paused && !switchingUpdates) $('updated').textContent='Updated '+new Date().toLocaleTimeString()+' \u00b7 Refreshes every 30s';
  } catch (e) {
    if (id===revision) notice(e.message,true);
  } finally {
    if (id===revision) {
      loading=false;
      $('refresh').disabled=paused || switchingUpdates;
    }
  }
}

async function change(path,body,message,dialog=$('editor')) {
  if (busy || paused || switchingUpdates) return;
  busy=true;
  updateWifiControls();
  $('pause').disabled=true;
  ++revision;
  $('enabled').disabled=true;
  for (const input of document.querySelectorAll('#rows input,dialog button')) input.disabled=true;
  try {
    await request('/api/'+path,body);
    dialog.close();
    notice(message);
  } catch (e) {
    if (dialog.open) dialog.querySelector('[role=alert]').textContent=e.message;
    else notice(e.message,true);
  } finally {
    if (path==='parental/hours') resetHours();
    busy=false;
    updateWifiControls();
    $('pause').disabled=switchingUpdates;
    for (const button of document.querySelectorAll('dialog button')) button.disabled=false;
    render();
    await refresh();
  }
}

const periods=['weekday','weekend'];
const timeString=minutes=>[Math.floor(minutes/60),minutes%60].map(n=>String(n).padStart(2,'0')).join(':');
let hoursEdit;
$('closeHours').onclick=()=>$('hours').close();
$('hours').oncancel=event=>{ if (busy) event.preventDefault(); };
$('hours').onclose=()=>{ hoursEdit=null; };

function updateHours() {
  const on=$('hoursEnabled').checked;
  $('hoursError').textContent='';
  $('hoursRanges').hidden=!on;
  $('hoursOff').hidden=on;
  $('hoursOff').textContent=hoursEdit.scheduled
    ? 'Save to remove both schedules for this device.'
    : 'Off. This device has no internet hours set.';
  $('saveHours').textContent=on?'Save hours':hoursEdit.scheduled?'Remove hours':'Done';
  for (const key of periods) {
    $(key+'From').disabled=$(key+'Until').disabled=!on || !$(key).checked;
  }
  $('controlsPrompt').hidden=hoursEdit.enabled || !on || !periods.some(key=>$(key).checked);
  $('enableControls').required=!$('controlsPrompt').hidden;
}

async function openHours(d) {
  const state=hoursEdit={mac:d.mac};
  $('hoursTarget').textContent=[d.hostname,d.mac].filter(Boolean).join(' / ');
  $('hoursStatus').textContent='Reading parental controls…';
  $('hoursError').textContent='';
  $('hoursSettings').hidden=true;
  $('enableControls').checked=false;
  $('hours').showModal();
  try {
    const index=await loadHours(true);
    if (state!==hoursEdit) return;
    const matches=index.byMac.get(d.mac.toUpperCase()) || [];
    const profile=matches[0];
    if (matches.length>1 || profile?.devices.length>1) {
      $('hoursStatus').textContent='This device shares a profile or belongs to multiple profiles. Manage it in the router’s parental controls.';
      return;
    }
    state.enabled=index.enabled;
    state.profile=profile?.name ?? null;
    state.scheduled=periods.some(key=>Boolean(profile?.[key].bedtime));
    $('hoursEnabled').checked=state.scheduled;
    const notes=profile ? ['Profile: '+profile.name] : [];
    if (profile?.paused) notes.push('This profile is paused.');
    if (profile && periods.some(key=>profile[key].limitMinutes)) notes.push('Daily limits still apply.');
    if (d.isBlackListed && data.blackListEnabled) notes.push('This device is also blacklisted.');
    $('hoursStatus').textContent=notes.join(' ');
    $('periods').innerHTML=periods.map(key=>{
      const bedtime=profile?.[key].bedtime;
      const [until,from]=bedtime || [1320,480];
      return `<label><input type="checkbox" id="${key}" ${!state.scheduled || bedtime?'checked':''}>${key==='weekday'?'Weekdays':'Weekends'}</label>
        <div class="times">
          <label>Allow from<input required type="time" id="${key}From" value="${timeString(from)}"></label>
          <label>Allow until<input required type="time" id="${key}Until" value="${timeString(until)}"></label>
        </div>`;
    }).join('');
    updateHours();
    $('hoursSettings').hidden=false;
  } catch(e) {
    if (state===hoursEdit) $('hoursStatus').textContent='Could not read parental controls. '+e.message;
  }
}
$('hoursEnabled').onchange=$('periods').onchange=updateHours;
$('hoursForm').onsubmit=async event=>{
  event.preventDefault();
  if (busy || $('hoursSettings').hidden) return;
  const {mac,profile,scheduled}=hoursEdit;
  const on=$('hoursEnabled').checked;
  if (!on && !scheduled) return $('hours').close();
  if (on && !periods.some(key=>$(key).checked)) {
    $('hoursError').textContent='Select weekdays or weekends, or turn off internet hours.';
    return;
  }
  const body={mac,profile,enableControls:!$('controlsPrompt').hidden && $('enableControls').checked};
  for (const key of periods) {
    const from=$(key+'From').valueAsNumber/60000;
    const until=$(key+'Until').valueAsNumber/60000;
    if (on && $(key).checked && !(from<until)) {
      $('hoursError').textContent='Choose a start time before the end time on the same day.';
      return;
    }
    body[key]=on && $(key).checked?[from,until]:null;
  }
  $('hoursError').textContent='';
  $('hoursSettings').disabled=true;
  try {
    await change('parental/hours',body,on?'Internet hours saved.':'Internet hours removed.',$('hours'));
  } finally {
    $('hoursSettings').disabled=false;
  }
};

function assignmentAddress(d) {
  return d.reservation?.enabled ? d.reservation.ip : d.ip || d.reservation?.ip;
}

$('rows').onclick = event => {
  const button=event.target.closest('[data-edit]');
  if (busy || paused || switchingUpdates || !button) return;
  const d=data.devices[button.closest('tr').dataset.id];
  if (button.dataset.edit==='hours') return openHours(d);
  const rename=button.dataset.edit==='hostname';
  edit={d,rename};
  $('wifiStatus').hidden=true;
  $('guestName').hidden=$('ssid').disabled=true;
  $('value').type='text';
  $('value').removeAttribute('autocomplete');
  $('value').required=true;
  $('editTitle').textContent=rename?'Edit hostname':'IP assignment';
  $('target').textContent=[d.hostname,d.mac].filter(Boolean).join(' / ');
  $('valueLabel').textContent=rename?'Hostname':'Static IP address (DHCP reservation)';
  $('value').maxLength=rename?32:15;
  $('value').value=(rename?d.hostname:assignmentAddress(d))||'';
  $('dynamic').hidden=rename || !d.reservation;
  $('save').textContent=rename?'Save name':'Reserve IP';
  $('help').textContent=rename?'Use letters, numbers, spaces, dots, hyphens or underscores.':'DHCP changes take effect when the device renews its lease.';
  $('editError').textContent='';
  $('editor').showModal();
  $('value').focus();
  $('value').select();
};
$('details').onclick=event=>{
  const button=event.target.closest('[data-wifi]');
  if (!button || busy || paused || switchingUpdates) return;
  const network=button.dataset.wifi;
  const {band,[network]:settings}=wifiNetworks[button.dataset.index];
  edit={network,band,settings};
  $('editTitle').textContent=(network==='guest'?'Guest Wi-Fi':'Wi-Fi')+' · '+band;
  $('target').textContent=settings.ssid || '';
  $('wifiStatus').hidden=false;
  $('guestName').hidden=$('ssid').disabled=network!=='guest';
  $('ssid').value=settings.ssid || '';
  $('wifiEnabled').checked=settings.enabled;
  $('valueLabel').textContent='New password (optional)';
  $('value').type='password';
  $('value').autocomplete='new-password';
  $('value').required=false;
  $('value').maxLength=63;
  $('value').value='';
  $('help').textContent='Leave the password blank to keep it. Changes may disconnect devices on this network.';
  $('editError').textContent='';
  $('dynamic').hidden=true;
  $('save').textContent='Save Wi-Fi settings';
  $('editor').showModal();
};
$('editor').addEventListener('close',()=>{
  if ($('value').type==='password') $('value').value='';
});
$('cancel').onclick=()=>$('editor').close();
$('editform').onsubmit=event=>{
  event.preventDefault();
  if (edit.network) {
    const {network,band,settings}=edit;
    const enabled=$('wifiEnabled').checked;
    const password=$('value').value;
    const ssid=$('ssid').value;
    const renamed=network==='guest' && ssid!==settings.ssid;
    if (enabled===settings.enabled && !password && !renamed) return $('editor').close();
    change('wifi/configure',{band,network,
      ...(renamed && {ssid}),
      ...(enabled!==settings.enabled && {enabled}),...(password && {password}),
    },'Wi-Fi settings saved.');
    return;
  }
  const {d,rename}=edit;
  const value=$('value').value.trim();
  if (rename) change('hosts/rename',{mac:d.mac,hostname:value},'Hostname saved.');
  else change('dhcp/reserve',{mac:d.mac,ip:value},'IP reserved for the next DHCP lease.');
};
$('dynamic').onclick=()=>change('dhcp/remove',{mac:edit.d.mac},'Reservation removed. The next lease will be dynamic.');
$('rows').onchange=event=>{
  const d=data.devices[event.target.closest('tr').dataset.id];
  const blocked=event.target.checked;
  change('blacklist/device',{mac:d.mac,blocked},!blocked?'Removed from blacklist.':
    data.blackListEnabled?'Device added to blacklist.':'Device listed. Turn on Blacklist to enforce blocking.');
};
$('enabled').onchange=()=>change('blacklist/enabled',{enabled:$('enabled').checked},
  $('enabled').checked?'Blacklist enabled for all listed devices.':'Blacklist disabled. Rules retained.');
$('search').oninput=render;
document.querySelectorAll('[data-sort]').forEach(btn=>btn.onclick=()=>{
  order=sort===btn.dataset.sort?-order:btn.dataset.sort==='bytes'?-1:1;
  sort=btn.dataset.sort;
  render();
});
document.querySelectorAll('[data-filter]').forEach(btn=>btn.onclick=()=>{
  filter=btn.dataset.filter;
  document.querySelectorAll('[data-filter]').forEach(b=>b.classList.toggle('selected',b===btn));
  render();
});
for(const key of ['info','devices']) $(key).onclick=()=>{
  page=key;
  $('info').classList.toggle('selected',key==='info');
  $('devices').classList.toggle('selected',key==='devices');
  $('heading').textContent=key==='info'?'Router info':'Network devices';
  $('list').hidden=$('master').hidden=key==='info';
  $('heading-performance').hidden=$('uptime').hidden=key==='info' || !data;
  $('details').hidden=key==='devices';
  refresh();
};
$('refresh').onclick=()=>{
  hoursCheckedAt=0;
  refresh();
};
$('pause').onclick=async()=>{
  const wasPaused=paused;
  switchingUpdates=true;
  updatePause(paused);
  let next=wasPaused;
  try {
    const result=await request(wasPaused?'/auth/resume':'/auth/pause',{});
    next=result.paused;
    if (result.warning) notice(result.warning,true);
  } catch(e) {
    notice(e.message,true);
  } finally {
    switchingUpdates=false;
    updatePause(next);
    if (!next) {
      resetHours();
      refresh();
    }
  }
};

function enter(isPaused=false) {
  $('password').value='';
  $('login').hidden=true;
  $('manager').hidden=false;
  updatePause(isPaused);
  refresh();
}
$('reveal').onclick=()=>{
  const visible=$('password').type==='text';
  $('password').type=visible?'password':'text';
  $('reveal').setAttribute('aria-label',visible?'Show password':'Hide password');
};
$('signin').onsubmit=async event=>{
  event.preventDefault();
  $('error').textContent='';
  $('submit').disabled=true;
  $('submit').textContent='Signing in...';
  try {
    await request('/auth/login',{password:$('password').value});
    enter();
  } catch(e) {
    $('error').textContent=e.message;
    $('password').select();
  } finally {
    $('submit').disabled=false;
    $('submit').innerHTML='Sign in '+icon('arrow');
  }
};
$('logout').onclick=async()=>{
  try {
    await request('/auth/logout',{});
    location.reload();
  } catch(e) { notice(e.message,true); }
};
request('/auth/session').then(s=>{
  if (s.signedIn) enter(s.paused);
  if (s.warning) notice(s.warning,true);
}).catch(e=>$('error').textContent=e.message);
setInterval(()=>{
  if (!$('manager').hidden && !document.hidden && !document.querySelector('dialog[open]') && !busy && !loading) refresh();
},30000);
