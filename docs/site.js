// PacketTrail website: the Plain | Engineer switch, the Ghost Fibers hero
// background, and the animated demo window (demo data, labelled as such).
import { ghostFibers } from './ghost-fibers.js';

const root = document.documentElement;
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const STILL = new URLSearchParams(location.search).has('still');

/* ---------- register switch ---------- */
const switches = document.querySelectorAll('.reg-switch');
function setRegister(reg, remember) {
  root.dataset.reg = reg;
  for (const s of switches) {
    for (const b of s.querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset.set === reg));
  }
  if (remember) {
    try { localStorage.setItem('pt.view', reg === 'eng' ? 'engineer' : 'plain'); } catch (e) { /* storage blocked: the choice just isn't remembered */ }
  }
}
for (const s of switches) {
  s.addEventListener('click', e => {
    const b = e.target.closest('button[data-set]');
    if (b) setRegister(b.dataset.set, true);
  });
  s.addEventListener('keydown', e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next = root.dataset.reg === 'eng' ? 'plain' : 'eng';
    setRegister(next, true);
    s.querySelector(`[data-set="${next}"]`).focus();
  });
}
setRegister(root.dataset.reg === 'eng' ? 'eng' : 'plain', false);

/* ---------- copy buttons (download commands) ---------- */
for (const b of document.querySelectorAll('[data-copy]')) {
  const label = b.textContent;
  b.addEventListener('click', async () => {
    const src = document.getElementById(b.dataset.copy);
    let done = 'Copied';
    try {
      await navigator.clipboard.writeText(src.textContent.trim());
    } catch (e) {
      // No clipboard access: select the text, so the usual copy shortcut works.
      const range = document.createRange();
      range.selectNodeContents(src);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      done = 'Selected';
    }
    b.textContent = done;
    b.dataset.done=done;
    clearTimeout(b._t);
    b._t = setTimeout(() => { b.textContent = label; delete b.dataset.done; }, 1800);
  });
}

/* ---------- Ghost Fibers ---------- */
const host = document.getElementById('fibers');
const dark = matchMedia('(prefers-color-scheme: dark)');
const narrow = matchMedia('(max-width: 720px)');
let fibers = null;
function fiberOptions() {
  const small = narrow.matches;
  const d = dark.matches;
  return {
    // Resolve light-dark() through the chart so the ribbons always match it.
    glowColor: getComputedStyle(document.querySelector('#chart .c-rx')).stroke,
    secondaryColor: getComputedStyle(document.querySelector('#chart .c-tx')).stroke,
    lineColor: '',
    gradient: 'depth',
    lightMode: !d,
    speed: 0.32,
    rotation: small ? 8 : 14,
    scale: small ? 1 : 1.3,
    threads: small ? 48 : 80,
    density: small ? 0.65 : 1,
    particles: small ? 0.25 : 0.45,
    // Keep highlights below saturation so the two colours stay distinct.
    glow: 0.8,
    foldGlow: 0.8,
    sparkle: 0.6,
    depthOfField: 0.7,
    brightness: d ? 2 : 1.1,
    vignette: 0.28,
    grain: 0.04,
    perspective: 0.62,
    hoverEffect: 'focus',
    paused: STILL, // ?still renders one frame, for screenshots
  };
}
function startFibers() {
  if (fibers) fibers.destroy();
  fibers = null;
  try { fibers = ghostFibers(host, fiberOptions()); } catch (e) { fibers = null; }
  host.classList.toggle('static', !fibers);
}
startFibers();
dark.addEventListener('change', () => fibers ? fibers.set(fiberOptions()) : startFibers());
narrow.addEventListener('change', () => fibers && fibers.set(fiberOptions()));

/* ---------- the demo window ---------- */
// Demo data, shaped like what the app shows: a game updater wakes up, climbs
// to the top by Total rate, holds while the callouts explain it, then the
// download finishes and it sinks back (the loop resets with a visible cause).
const APPS = [
  { id: 'chrome', name: 'chrome.exe', base: 14.6, ips: 34, rtt: '46.9 ms', loss: '0.25%', tint: '#5f8fd8' },
  { id: 'teams', name: 'ms-teams.exe', base: 5.28, ips: 2, rtt: '121 ms', loss: '0.06%', tint: '#7b6fd6' },
  { id: 'onedrive', name: 'OneDrive.exe', base: 1.03, ips: 1, rtt: '54.7 ms', loss: '0.05%', tint: '#3d8fd6' },
  { id: 'svchost', name: 'svchost.exe', base: 0.52, ips: 1, rtt: '54.9 ms', loss: '0.02%', tint: '#7d828c' },
  { id: 'spotify', name: 'Spotify.exe', base: 0.32, ips: 3, rtt: '41.2 ms', loss: '0.03%', tint: '#3fae6a' },
  // a game download is almost all download: 48.2 Mbps total = 46.9 down + 1.3 up
  { id: 'steam', name: 'steam.exe', base: 0.18, ips: 6, rtt: '46.0 ms', loss: '0.04%', tint: '#5a6b85', peak: 48.2, up: 0.027, wobble: 0.35 },
];
const UP_SHARE = 0.075;
const upShare = a => a.up ?? UP_SHARE;
const LOOP = 15000;
const RAMP_AT = 1500, PEAK_AT = 4800, FALL_AT = 11200, CALM_AT = 13400;
let ROW_H = 38;
const searchDemo = document.getElementById('demoSearch');
const sheet = document.getElementById('demoSheet');

const rowsEl = document.getElementById('rows');
const kDown = document.getElementById('kDown');
const kUp = document.getElementById('kUp');
const chart = document.getElementById('chart');
const stage = document.getElementById('demo');
const c1 = stage.querySelector('.c1');
const c2 = stage.querySelector('.c2');

function fmt(mbps) {
  if (mbps >= 100) return `${mbps.toFixed(0)} Mbps`;
  if (mbps >= 10) return `${mbps.toFixed(1)} Mbps`;
  if (mbps >= 1) return `${mbps.toFixed(2)} Mbps`;
  const k = mbps * 1000;
  return k >= 100 ? `${k.toFixed(0)} kbps` : `${k.toFixed(1)} kbps`;
}
const ease = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

const rows = new Map();
for (const a of APPS) {
  const el = document.createElement('button');
  el.className = 'w-row';
  el.setAttribute('aria-label','Inspect '+a.name);
  el.onclick = () => {
    stop();
    const row = rows.get(a.id);
    document.getElementById('demoName').textContent = a.name;
    document.getElementById('demoRate').textContent = '↓ '+row.r.textContent+'   ·   ↑ '+row.t.textContent;
    document.getElementById('demoRemote').textContent = a.ips+' remote IPs · RTT '+a.rtt+' · Loss '+a.loss;
    sheet.showModal();
  };
  el.innerHTML = `<span class="app"><i style="background:${a.tint}"></i>${a.name}</span><span class="num tot"></span><span class="num r"></span><span class="num t"></span><span class="num ips">${a.ips}</span><span class="num ips">${a.rtt}</span><span class="num ips">${a.loss}</span>`;
  rowsEl.appendChild(el);
  rows.set(a.id, { el, tot: el.children[1], r: el.children[2], t: el.children[3] });
}

function rateAt(a, t) {
  const wobble = 1 + (a.wobble ?? 1) * (0.045 * Math.sin(t / 610 + a.base * 3.1) + 0.025 * Math.sin(t / 233 + a.ips));
  if (!a.peak) return a.base * wobble;
  let v = a.base;
  if (t >= RAMP_AT && t < PEAK_AT) v = a.base + (a.peak - a.base) * ease((t - RAMP_AT) / (PEAK_AT - RAMP_AT));
  else if (t >= PEAK_AT && t < FALL_AT) v = a.peak;
  else if (t >= FALL_AT && t < CALM_AT) v = a.peak + (a.base - a.peak) * ease((t - FALL_AT) / (CALM_AT - FALL_AT));
  return v * wobble;
}

let order = APPS.map(a => a.id);
let lastSort = -1;
const history = [];
let lastSample = -1;

function draw(t, now) {
  let down = 0, up = 0;
  const rates = {};
  for (const a of APPS) {
    const v = rateAt(a, t);
    rates[a.id] = v;
    down += v * (1 - upShare(a));
    up += v * upShare(a);
    const r = rows.get(a.id);
    r.tot.textContent = fmt(v);
    r.r.textContent = fmt(v * (1 - upShare(a)));
    r.t.textContent = fmt(v * upShare(a));
  }
  // re-rank a couple of times a second, like the app's live table
  if (now - lastSort > 450 || lastSort < 0) {
    lastSort = now;
    const prev = new Map(order.map((id, i) => [id, i]));
    order = APPS.map(a => a.id).sort((x, y) => rates[y] - rates[x]);
    layoutRows(prev);
  }
  function layoutRows(prev) {
    const visibleRows = order.filter(id => !rows.get(id).el.hidden);
    document.getElementById('demoCount').textContent = visibleRows.length ? visibleRows.length+(visibleRows.length===1?' row':' rows') : 'No matches';
    visibleRows.forEach((id, i) => {
      const el = rows.get(id).el;
      el.classList.toggle('rising', i < prev.get(id)); // the row moving up slides over the one it passes
      el.style.transform = `translateY(${i * ROW_H}px)`;
    });
  }
  kDown.textContent = fmt(down);
  kUp.textContent = fmt(up);

  if (now - lastSample > 180 || lastSample < 0) {
    lastSample = now;
    history.push([down, up]);
    if (history.length > 80) history.shift();
    plot();
  }
  const story = t >= PEAK_AT + 400 && t < FALL_AT - 200;
  const who = story && t >= PEAK_AT + 1400;
  const steam = rows.get('steam').el;
  steam.classList.toggle('hot', rates.steam > 30);
  steam.classList.toggle('ipfocus', who); // c2 is about this row's remote IPs
  c1.classList.toggle('show', story);
  c2.classList.toggle('show', who);
}

function plot() {
  document.getElementById('peakDown').textContent = 'Peak ' + fmt(Math.max(...history.map(p=>p[0])));
  document.getElementById('peakUp').textContent = 'Peak ' + fmt(Math.max(...history.map(p=>p[1])));
  const max = 80;
  const n = 80;
  const x = i => (i + (n - history.length)) * (400 / (n - 1));
  const y = v => 88 - Math.min(v, max) / max * 82;
  let rx = '', tx = '';
  history.forEach(([d, u], i) => {
    rx += `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(d).toFixed(1)}`;
    tx += `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(u).toFixed(1)}`;
  });
  const [area, lineRx, lineTx] = chart.children;
  lineRx.setAttribute('d', rx);
  lineTx.setAttribute('d', tx);
  if (history.length > 1) area.setAttribute('d', `${rx}L${x(history.length - 1).toFixed(1)} 90L${x(0).toFixed(1)} 90Z`);
}

function placeCallouts() {
  // Callouts sit just under the top row; a leader line runs up into the row
  // to the cell they talk about (c1: the app name, c2: its Remote IPs count).
  const rowTop = rowsEl.getBoundingClientRect().top - stage.getBoundingClientRect().top;
  const gap = ROW_H + 4; // boxes start on row 3, so no row is half covered
  stage.style.setProperty('--row1', `${rowTop + ROW_H + gap}px`);
  stage.style.setProperty('--lead-h', `${gap + ROW_H / 2}px`);
  // c2 covers whole cells only: from the gap after Total rate to the visible
  // edge. When that is too narrow (smaller screens), it sits under the window.
  const heads = stage.querySelectorAll('.w-head > span');
  const total = heads[1], ips = heads[4];
  const stageLeft = stage.getBoundingClientRect().left;
  const frameRight = stage.querySelector('.win').getBoundingClientRect().right - stageLeft;
  const visibleRight = Math.min(frameRight, document.documentElement.clientWidth - stageLeft) - 10;
  const left = total.getBoundingClientRect().right - stageLeft + 7;
  c1.style.setProperty('--lead', (rowsEl.getBoundingClientRect().left - c1.getBoundingClientRect().left + 22) + 'px');
  const width = Math.min(300, visibleRight - left);
  const anchorX = ips.getBoundingClientRect().right - stageLeft - 26; // just left of the count, not on it
  const fits = innerWidth > 640 && ips.offsetWidth > 0 && width >= 210 && anchorX >= left && anchorX <= left + width;
  c2.classList.toggle('anchored', fits);
  if (fits) {
    c2.style.left = `${left}px`;
    c2.style.width = `${width}px`;
    c2.style.setProperty('--lead', `${anchorX - left}px`);
  } else {
    c2.style.left = '';
    c2.style.width = '';
  }
}

// The poster: the payoff frame, with the chart already showing the climb. It is
// what reduced motion shows, and where the loop starts, so the first thing a
// visitor sees is the result rather than a quiet table.
const POSTER_AT = PEAK_AT + 2600;
function poster() {
  history.length = 0;
  for (let i = 0; i < 80; i++) {
    const tt = Math.max(0, POSTER_AT - (79 - i) * 180);
    let d = 0, u = 0;
    for (const a of APPS) { const v = rateAt(a, tt); d += v * (1 - upShare(a)); u += v * upShare(a); }
    history.push([d, u]);
  }
  lastSample = Infinity;
  lastSort = -1;
  draw(POSTER_AT, 0);
  plot();
  lastSample = -1;
}

let running = false, raf = 0, start = 0, visible = false, resumeAt = POSTER_AT;
function frame(now) {
  if (!running) return;
  if (!start) start = now - resumeAt;
  const t = (now - start) % LOOP;
  resumeAt = t;
  draw(t, now);
  raf = requestAnimationFrame(frame);
}
function play() {
  if (sheet.open || demoView !== 'apps' || !demoPlaying || running || reduce.matches || !visible || document.hidden) return;
  running = true;
  start = 0;
  lastSort = -1;
  raf = requestAnimationFrame(frame);
}
function stop() { running = false; cancelAnimationFrame(raf); }

let demoPlaying = true;
let demoView = 'apps';
const playButton = document.createElement('button');
playButton.textContent = 'Pause demo';
playButton.className = 'demo-play';
stage.querySelector('.win-bar').append(playButton);
playButton.hidden = reduce.matches;
reduce.addEventListener('change', () => { playButton.hidden = reduce.matches || demoView !== 'apps'; });
playButton.onclick = () => {
  demoPlaying = !demoPlaying;
  playButton.textContent = demoPlaying ? 'Pause demo' : 'Play demo';
  if (demoPlaying) play(); else stop();
};
for (const button of stage.querySelectorAll('[data-demo]')) {
  button.onclick = () => {
    const view = demoView = button.dataset.demo;
    if (view === 'ips') { filterDemoIPs(); document.getElementById('demoNetworksBack').hidden=true; }
    if (view !== 'tools' && timer) cancelDemo();
    if (view !== 'apps') stop(); else play();
    playButton.hidden = reduce.matches || view !== 'apps';
    for (const item of stage.querySelectorAll('[data-demo]')) item.setAttribute('aria-pressed', item === button);
    for (const item of stage.querySelectorAll('[data-panel]')) item.hidden = item.dataset.panel !== view;
    for (const item of stage.querySelectorAll('.w-head,.w-rows,.callout,#demoToolbar')) item.hidden = view !== 'apps';
    const template = document.getElementById('demoMap');
    if (view === 'map' && template) template.replaceWith(template.content.cloneNode(true));
    if (view === 'apps') placeCallouts();
  };
}

const demoClearAsn = document.getElementById('demoClearAsn');
function filterDemoIPs(asn) {
  for (const row of stage.querySelectorAll('[data-sample-asn]')) row.hidden = !!asn && row.dataset.sampleAsn !== asn;
  document.getElementById('demoIpHeading').textContent = asn ? 'Remote IPs · AS' + asn : 'Remote IPs · Sample connections';
  demoClearAsn.hidden = !asn;
  document.getElementById('samplePin').hidden=true;
}
demoClearAsn.onclick = () => filterDemoIPs();
const networksDemo = [
  {name:'Valve',asn:'32590',traffic:'362 MB',share:'64%',rtt:'46 ms',loss:'0.1%',policy:'Selective',ix:'Frankfurt'},
  {name:'Cloudflare',asn:'13335',traffic:'147 MB',share:'26%',rtt:'46.9 ms',loss:'0%',policy:'Open',ix:'Cape Town'},
  {name:'Microsoft',asn:'8075',traffic:'56 MB',share:'10%',rtt:'121 ms',loss:'0.3%',policy:'Selective',ix:'Johannesburg'}
];
const presetsDemo = {
  Overview:['Traffic','Off-net share','traffic','share'],
  Performance:['Avg RTT','Loss ↓','rtt','loss'],
  Peering:['Policy','Shared IX','policy','ix']
};
const networkPanel = stage.querySelector('[data-panel="map"]');
const demoNetworkTable = document.getElementById('demoNetworks');
const demoDetail = document.getElementById('networkSample');
function showNetworkPreset(name) {
  const [a,b,key1,key2]=presetsDemo[name];
  for (const button of networkPanel.querySelectorAll('[data-preset]')) button.setAttribute('aria-pressed',button.dataset.preset===name);
  demoNetworkTable.innerHTML=`<thead><tr><th>Network</th><th>ASN</th><th>${a}</th><th>${b}</th></tr></thead>
    <tbody>${networksDemo.map(n=>`<tr><td><button data-network="${n.asn}">${n.name}</button></td><td>AS${n.asn}</td><td>${n[key1]}</td><td>${n[key2]}</td></tr>`).join('')}</tbody>`;
}
function showNetworkSample(asn, section) {
  const n=networksDemo.find(item=>item.asn===asn);
  const row=stage.querySelector('[data-sample-asn="'+asn+'"]');
  const detail = {
    Overview:n.traffic+' · '+n.rtt+' RTT · '+n.loss+' loss',
    'Remote IPs':row.cells[0].textContent+' · '+row.cells[1].textContent,
    Peering:n.policy+' policy · Shared exchange in '+n.ix
  };
  demoDetail.innerHTML=`<div class="demo-controls"><strong>${n.name} · AS${asn}</strong><button data-dismiss>Close</button></div>
    <div class="demo-controls">${Object.keys(detail).map(k=>`<button data-section="${k}" aria-pressed="${section===k}">${k}</button>`).join('')}</div>
    <p>${detail[section]}</p><div class="demo-controls"><button data-view-asn="${asn}">Open filtered list ↗</button></div>`;
  demoDetail.dataset.asn=asn;
  demoDetail.hidden=false;
  demoDetail.querySelector('[aria-pressed=true]').focus({preventScroll:true});
}
networkPanel.onclick=e=>{
  const b=e.target.closest('button');
  if (!b) return;
  if (b.id==='demoRoute') {
    const route=document.getElementById('demoRoutePanel');
    route.hidden=!route.hidden;
    b.setAttribute('aria-expanded',String(!route.hidden));
  }
  if (b.dataset.preset) showNetworkPreset(b.dataset.preset);
  if (b.dataset.network) showNetworkSample(b.dataset.network,networkPanel.querySelector('[data-preset][aria-pressed=true]').dataset.preset==='Peering'?'Peering':'Overview');
  if (b.dataset.section) showNetworkSample(demoDetail.dataset.asn,b.dataset.section);
  if (b.hasAttribute('data-dismiss')) {
    demoDetail.hidden=true;
    networkPanel.querySelector('[data-network="'+demoDetail.dataset.asn+'"]').focus({preventScroll:true});
  }
  if (b.dataset.viewAsn) {
    stage.querySelector('[data-demo="ips"]').click();
    filterDemoIPs(b.dataset.viewAsn);
    document.getElementById('demoNetworksBack').hidden=false;
    demoClearAsn.focus({preventScroll:true});
  }
};
document.getElementById('demoNetworksBack').onclick=()=>{
  stage.querySelector('[data-demo="map"]').click();
  demoDetail.querySelector('[aria-pressed=true]').focus({preventScroll:true});
};
networkPanel.onkeydown=e=>{ if(e.key==='Escape') demoDetail.querySelector('[data-dismiss]')?.click(); };
showNetworkPreset('Overview');

function refreshDemoRows() {
  const query=searchDemo.value.trim().toLowerCase();
  for (const app of APPS) rows.get(app.id).el.hidden=!app.name.toLowerCase().includes(query);
  stage.classList.toggle('filtering',!!query);
  lastSort=-1;
  draw(resumeAt,performance.now());
  placeCallouts();
}
searchDemo.oninput=refreshDemoRows;
const density=stage.querySelectorAll('.demo-density button');
density.forEach((button,i)=>button.onclick=()=>{
  density.forEach(b=>b.setAttribute('aria-pressed',b===button));
  ROW_H=i?50:38;
  rowsEl.style.setProperty('--demo-height',ROW_H+'px');
  refreshDemoRows();
});
const options=document.getElementById('demoOptions');
document.getElementById('demoColumns').onclick=()=>{
  options.returnValue='';
  options.querySelector('form').elements.view.value=stage.classList.contains('latency')?'latency':'traffic';
  options.showModal();
};
options.onclose=()=>{
  if (options.returnValue!=='apply') return;
  stage.classList.toggle('latency',options.querySelector('form').elements.view.value==='latency');
  placeCallouts();
};
document.getElementById('demoClose').onclick=()=>sheet.close();
sheet.onclose=play;
sheet.onclick=e=>{if(e.target===sheet && e.clientX<sheet.getBoundingClientRect().left)sheet.close();};

const pauseMonitor=document.getElementById('demoPause');
const latency=document.getElementById('demoLatency');
latency.setAttribute('d',Array.from({length:101},(_,i)=>(i?'L':'M')+i*5+' '+(34+4*Math.sin(i*.8)+3*Math.cos(i*2.7)-(i===45?17:0))).join(' '));
pauseMonitor.onclick=()=>{
  const paused=latency.classList.toggle('paused');
  pauseMonitor.textContent=paused?'Resume':'Pause';
  document.getElementById('demoHealth').textContent=paused?'Paused · Last reading':'Responding';
};
const runDemo=document.getElementById('demoRun');
const demoPhase=document.getElementById('demoPhase');
const meters=stage.querySelectorAll('.demo-speeds progress');
let timer;
function cancelDemo() {
  clearInterval(timer);
  timer=null;
  runDemo.textContent='Run sample test';
  demoPhase.textContent='Sample cancelled';
}
runDemo.onclick=()=>{
  if(timer){cancelDemo();return;}
  runDemo.textContent='Cancel';
  let step=0;
  meters.forEach(m=>{m.value=0;m.previousElementSibling.textContent='—';});
  demoPhase.textContent='Connecting · Simulated data only';
  timer=setInterval(()=>{
    const up=step>=7, index=step%7;
    const meter=meters[Number(up)];
    meter.value=index+1;
    meter.previousElementSibling.textContent=(up?[36,41,45,49,52,54,56.7]:[46,59,67,72,76,79,80.7])[index]+' Mbps';
    demoPhase.textContent=(up?'Upload':'Download')+' · '+meter.value+' of 7 transfers';
    if(++step===14){cancelDemo();demoPhase.textContent='Sample complete · Simulated data only';}
  },330);
};
function openRelease() {
  const entry = document.getElementById(location.hash.slice(1));
  if (entry?.matches('#release-notes details')) entry.open = true;
}
addEventListener('hashchange',openRelease);
openRelease();
placeCallouts();
poster();
addEventListener('resize', placeCallouts);
new IntersectionObserver(entries => {
  visible = entries.some(e => e.isIntersecting);
  visible ? play() : stop();
}, { threshold: 0.15 }).observe(stage);
document.addEventListener('visibilitychange', () => (document.hidden ? stop() : play()));
reduce.addEventListener('change', () => { if (reduce.matches) { stop(); poster(); } else play(); });

// Open the same capture used by the responsive crop, including its light variant.
const photo=document.createElement('dialog');
photo.className='capture-view';
photo.setAttribute('aria-label','Full dashboard screenshot');
photo.innerHTML='<form method="dialog"><button aria-label="Close screenshot">✕</button></form>';
document.body.append(photo);
photo.onclick=e=>{if(e.target===photo)photo.close();};
for(const crop of document.querySelectorAll('.shot .crop')){
  const source=crop.querySelector('img');
  const expand=document.createElement('button');
  expand.className='expand-capture';
  expand.setAttribute('aria-label','Enlarge screenshot. '+source.alt);
  expand.innerHTML='<span aria-hidden="true">⤢</span>';
  expand.onclick=()=>{
    const full=photo.querySelector('img') || photo.appendChild(new Image());
    full.src=source.currentSrc||source.src;
    full.alt=source.alt;
    photo.showModal();
  };
  crop.append(expand);
}

const compareTab = document.getElementById('demoSwitch');
const speedTab = document.getElementById('demoSpeed');
for (const tab of [compareTab,speedTab]) tab.onclick = () => {
  const compare = tab === compareTab;
  compareTab.setAttribute('aria-pressed',compare);
  speedTab.setAttribute('aria-pressed',!compare);
  document.getElementById('demoCompare').hidden = !compare;
  document.getElementById('demoThroughput').hidden = compare;
};
document.getElementById('demoPing').onclick = () => {
  const output = document.getElementById('samplePing');
  output.textContent = 'Running sample…';
  setTimeout(() => {output.innerHTML = '<strong>Ping comparison</strong><br>This PC · 12.5 ms<div class="sample-meter"></div>Cape Town · 2.1 ms<div class="sample-meter short"></div>$ ping 9.9.9.9<br>4 received, 0% loss';},600);
};

document.getElementById('latencyJump').onclick=()=>stage.querySelector('[data-demo="monitors"]').click();
const timelineToggle = document.getElementById('timelineToggle');
timelineToggle.onclick=()=>{
  const timeline=document.getElementById('sampleTimeline');
  timeline.hidden=!timeline.hidden;
  timelineToggle.setAttribute('aria-expanded',String(!timeline.hidden));
};
const samplePin=document.getElementById('samplePin');
for (const button of stage.querySelectorAll('.pin-address')) {
  const address=button.parentElement.firstChild.textContent.trim();
  button.setAttribute('aria-label','Pin '+address);
  button.onclick=()=>{
    samplePin.hidden=false;
    samplePin.querySelector('strong').textContent='Pinned · '+address;
    const status=samplePin.querySelector('span');
    status.textContent='';
    samplePin.querySelector('button').onclick=()=>{status.textContent='Sample reply · '+button.closest('tr').lastElementChild.textContent;};
    samplePin.querySelector('button:last-of-type').onclick=()=>{samplePin.hidden=true;button.focus();};
  };
}
for(const button of stage.querySelectorAll('[data-sort]'))button.onclick=()=>{
  const body=stage.querySelector('[data-panel="system"] tbody');
  const value=row=>{
    const text=row.cells[Number(button.dataset.sort)].textContent;
    return parseFloat(text)*(text.includes('GB')?1024:1);
  };
  body.append(...Array.from(body.rows).sort((a,b)=>value(b)-value(a)));
  for(const option of stage.querySelectorAll('[data-sort]'))option.setAttribute('aria-pressed',String(button===option));
};

// Illustrative scenarios are independent of the animated app workspace.
function setupScenarios() {
  const cases=[
  {
   q:'Why is my game latency so high?',panel:'Applications',metric:'Game server ping',values:['148 ms','32 ms'],action:'Pause the Steam update',event:'Update paused',
   story:['Your game starts lagging just as Steam begins a large update. The download is using 48 Mbps on a 50 Mbps connection. What happens if you pause it?','Ping fell from 148 ms to 32 ms after the update paused. In this example, competing traffic was adding delay. Try scheduling updates outside your gaming hours.'],
   rows:[['Application','Download','Round trip'],['Game','0.8 Mbps',['148 ms','32 ms']],['Steam',['48 Mbps','0 Mbps'],['46 ms','—']],['Discord','0.2 Mbps',['136 ms','24 ms']]],
   steps:[['Find the spike','Check when your game ping rises.'],['Check Applications','Sort by download rate to spot a busy background app.'],['Test one change','Pause the update in Steam and compare your in-game ping.']]
  },
  {
   q:'Why is my download taking so long?',panel:'Applications',metric:'Browser download rate',values:['5 Mbps','44 Mbps'],action:'Pause cloud sync',event:'Sync paused',
   story:['Your browser is downloading a 1 GB file at just 5 Mbps. OneDrive is also fetching a folder at 39 Mbps. Try pausing sync while the file downloads.','The browser now gets 44 Mbps. At that rate, a fresh 1 GB download would take about 3 minutes instead of 27. Resume sync when the file finishes.'],
   rows:[['Application','Download','Share'],['Browser',['5 Mbps','44 Mbps'],['11%','98%']],['OneDrive',['39 Mbps','0 Mbps'],['87%','0%']],['Other apps','1 Mbps','2%']],
   steps:[['Check the total','The connection is moving 45 Mbps, even while the browser feels slow.'],['Find the competition','Compare each app’s download rate with the total.'],['Repeat the test','Pause sync in OneDrive. If the rate stays low, try a different download source.']]
  },
  {
   q:'Why are my network sessions dropping?',panel:'Monitors',metric:'Gateway packet loss · last 20 probes',values:['15%','0%'],action:'Switch to Ethernet',event:'Wired connection',
   story:['An SSH session keeps disconnecting. The router and two public targets miss replies at the same time over Wi-Fi. Try a wired connection to isolate the local link.','All three targets replied to the latest 20 probes over Ethernet. This points to the Wi-Fi link. Reconnect over Wi-Fi near the router to see whether the drops return.'],
   rows:[['Monitor','Replies','Loss'],['Gateway',['17 / 20','20 / 20'],['15%','0%']],['Cloudflare',['17 / 20','20 / 20'],['15%','0%']],['Quad9',['17 / 20','20 / 20'],['15%','0%']]],
   steps:[['Monitor the router','Use the local gateway as your first checkpoint.'],['Compare targets','Look for gaps at the same time across several destinations.'],['Isolate the link','Retest over Ethernet. Missed ping replies alone don’t prove a session failed.']]
  }];
  const el=id=>document.querySelector('#guide #'+id),tabs=[...document.querySelectorAll('#guide .choices button')];
  let selected=0,after=false;
  function render(){
   const c=cases[selected],state=Number(after),write=(id,text)=>el(id).textContent=text;
   tabs.forEach((b,i)=>b.setAttribute('aria-pressed',String(i===selected)));
   write('question',c.q);write('panel',c.panel);write('metric',c.metric);write('story',c.story[state]);write('value',c.values[state]);write('action',after?'↺  Reset example':c.action);write('event',after?c.event:'');
   el('stats').innerHTML=c.rows.map((row,i)=>{let tag=i?'td':'th';return '<tr>'+row.map(x=>'<'+tag+'>'+(Array.isArray(x)?x[state]:x)+'</'+tag+'>').join('')+'</tr>'}).join('');
   el('steps').innerHTML=c.steps.map(([title,body],i)=>'<div><span>0'+(i+1)+'</span><b>'+title+'</b><p>'+body+'</p></div>').join('');
   const loss=selected===2;
   const points=Array.from({length:121},(_,i)=>{
   let fixed=after&&i>=60;
   let y=loss?(fixed?102:24):selected===0?(fixed?88:27):(fixed?21:95);
   if(i<16&&!loss)y=selected===0?88:21;
   return i*5+','+(y+(loss?0:(Math.sin(i*12.8)+Math.cos(i*2.6)+Math.sin(i*.55))*(fixed?1.5:3))).toFixed(1);
   });
   let line=loss?'M0 24 H'+(after?'300 V102 H600':'600'):'M'+points.join(' ');
   el('guide-chart').innerHTML='<svg viewBox="0 0 600 116" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="guide-fill" x2="0" y2="1"><stop stop-color="#4386ff" stop-opacity=".28"/><stop offset="1" stop-color="#4386ff" stop-opacity="0"/></linearGradient></defs><path d="M0 20H600M0 60H600M0 100H600" stroke="#8596ac" stroke-opacity=".28" stroke-dasharray="2 5"/><path fill="url(#guide-fill)" d="'+line+' V116H0Z"/><path d="'+line+'" fill="none" stroke="#498cff" stroke-width="2.5" vector-effect="non-scaling-stroke"/>'+(after?'<path d="M300 0V116" stroke="#889bb5" stroke-dasharray="4 4"/>':'')+'</svg>';
   write('announce',c.q+' '+c.metric+' '+c.values[state]+'. '+c.story[state]);
  }
  tabs.forEach((b,i)=>b.onclick=()=>{if(selected!==i){selected=i;after=false;render()}});
  el('action').onclick=()=>{after=!after;render()};
  render();
}
setupScenarios();
