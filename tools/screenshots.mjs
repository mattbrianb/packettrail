// Render the actual dashboard with synthetic fixtures; no live traffic is read.
// Requires Node.js 22+ and Chrome. Run from the repository: node tools/screenshots.mjs
import http from 'node:http';
import { readFile, writeFile, mkdir, unlink } from 'node:fs/promises';
import { resolve, join, extname, sep } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const root = process.cwd();
const now = Math.floor(Date.now() / 1000);
const wave = (i, phase = 0) => 1 + 0.12 * Math.sin(i * 0.23 + phase) + 0.06 * Math.sin(i * 1.13 + phase);
const series = Array.from({ length: 300 }, (_, i) => ({ t: now - 299 + i, in: Math.round(5.55e6 * wave(i)), out: Math.round(462500 * wave(i, 2)) }));
const names = ['chrome.exe', 'steam.exe', 'ms-teams.exe', 'OneDrive.exe', 'Discord.exe', 'pwsh.exe', 'msedgewebview2.exe', 'svchost.exe', 'Spotify.exe', 'explorer.exe', 'SearchHost.exe', 'RuntimeBroker.exe', 'ApplicationFrameHost.exe', 'Widgets.exe'];
const rates = [15.3, 9.92, 5.41, 4.36, 2.74, 2.58, 1.25, 1, 0.519, 0.478, 0.351, 0.229, 0.152, 0.111];
const apps = names.map((name, i) => ({ key: name, name, path: 'C:\\Applications\\' + name, pids: String(24688 + i * 117), rateIn: rates[i] * 1e6 / 8, rateOut: rates[i] * 1e6 / 8 * 0.08, in: Math.round(364e6 / (1 + i * 0.6)), out: Math.round(30.2e6 / (1 + i * 0.6)), total: Math.round(394.2e6 / (1 + i * 0.6)), ips: i === 0 ? 33 : Math.max(1, 14 - i), flows: i === 0 ? 36 : Math.max(1, 18 - i), first: now - 2400, last: now, rtt: i === 0 ? 46.9 : 12 + i * 6.7, retrans: 100, retransPct: 0.15, lossInPct: i === 0 ? 0.25 : i === 4 ? 1.5 : 0.04, spark: Array.from({ length: 60 }, (_, j) => rates[i] * 1e6 / 8 * wave(j, i)) }));
const networks = [
  ['1.1.1.1', 'one.one.one.one', 'CA', 'Canada', 'Toronto', 13335, 'Cloudflare, Inc.'],
  ['8.8.8.8', 'dns.google', 'US', 'United States', 'Mountain View', 15169, 'Google LLC'],
  ['9.9.9.9', 'dns.quad9.net', 'CH', 'Switzerland', 'Zurich', 19281, 'Quad9'],
  ['1.0.0.1', 'one.one.one.one', 'GB', 'United Kingdom', 'London', 13335, 'Cloudflare, Inc.'],
  ['8.8.4.4', 'dns.google', 'DE', 'Germany', 'Frankfurt', 15169, 'Google LLC'],
];
const ips = Array.from({ length: 14 }, (_, i) => { const n = networks[i % networks.length]; return { ip: i < 5 ? n[0] : `203.0.113.${i + 10}`, host: i < 5 ? n[1] : `cdn-${i}.example.com`, ptr: i < 5 ? n[1] : `edge-${i}.example.com`, cc: n[2], country: n[3], city: n[4], region: '', asn: n[5], asOrg: n[6], network: '203.0.113.0/24', scope: '', rateIn: 1.4e6 / (i + 1), rateOut: 90000 / (i + 1), in: 242e6 / (i + 1), out: 18e6 / (i + 1), total: 260e6 / (i + 1), apps: names.slice(0, 2 + i % 3).join(', '), appKeys: names.slice(0, 2), ports: '443, 53', first: now - 2400, last: now, rtt: 11.4 + i * 3.6, retransPct: 0.12, lossInPct: 0, retrans: 0 }; });
const monitors = [['Cloudflare DNS', '1.1.1.1', 11.4], ['Google DNS', '8.8.8.8', 12.0], ['Quad9 DNS', '9.9.9.9', 12.5]].map(([name, target, avg], i) => ({ id: i + 1, name, target, addr: target, method: 'icmp', port: 0, interval: 2, enabled: true, created: now - 600, last: avg, sent: 300, recv: 300, loss: 0, min: avg - 2.1, avg, max: avg + 4.1, jitter: 1.86, health: 'ok', spark: Array.from({ length: 60 }, (_, j) => avg * wave(j, i)) }));
const history = Array.from({ length: 450 }, (_, i) => ({ t: now - 898 + i * 2, cpu: 22 + 7 * Math.sin(i / 14), maxCore: 44 + 15 * Math.sin(i / 10), dpc: 1.2, mem: 92 + i / 150, diskBusy: 15 * wave(i), diskR: 6e6 * wave(i), diskW: 3e6 * wave(i, 1), diskLat: 1.4, netRx: 5.55e6 * wave(i), netTx: 462500 * wave(i, 2), outSegs: 3000, retrans: 2, udpErrs: 0 }));
const system = {
  ready: true, host: 'DEMO-PC', os: 'windows', uptime: 145800, t: now * 1000,
  cpu: { busy: 23, user: 17, system: 6, dpc: 0.8, irq: 0.4, hasDpc: true, hasWait: false, count: 16, cores: Array.from({ length: 16 }, (_, i) => 13 + (i * 17) % 52) },
  mem: { pct: 95, total: 17.1e9, used: 16.245e9, avail: 855e6, commitUsed: 26.1e9, commitLimit: 30e9 },
  diskIO: { has: true, split: true, read: 6e6, write: 3e6, busy: 16, latency: 1.4, queue: 0.2 },
  tcp: { has: true, outSegs: 3000, inSegs: 4300, retrans: 2, retransPct: 0.067, retransPct1: 0.067, resets: 0.2, fails: 0, estab: 86, inErrs: 0, udpErrs: 0, udpIn: 24, udpOut: 19 },
  history, hints: [{ level: 'bad', area: 'mem', title: 'Memory is nearly full', text: 'Physical memory has stayed above 92%. Close an unused application and check whether performance improves.' }], notes: [],
  ifaces: [{ id: 'demo-ethernet', name: 'Ethernet', desc: 'Gigabit Ethernet adapter', kind: 'ethernet', physical: true, up: true, speed: 1e9, speedTx: 1e9, mtu: 1500, mac: '02:00:00:00:00:01', rx: 5.55e6, tx: 462500, rxUtil: 4.44, txUtil: 0.37, rxBytes: 1.09e9, txBytes: 89.7e6, errs: 0, discards: 0, errsRecent: 0, discardsRecent: 0 }],
  disks: [{ mount: 'C:\\', label: 'System', fs: 'NTFS', total: 1e12, free: 640e9, pct: 36 }],
  procs: apps.map((a, i) => ({ pid: Number(a.pids), name: a.name, path: a.path, cpu: 5 / (i + 1), mem: Math.round(1.3e9 / (i + 1)), io: 1e6 / (i + 1), threads: 24 + i, handles: 300 + i * 16, app: a.key, netIn: a.rateIn, netOut: a.rateOut })),
};
const status = { app: 'packettrail', version: '1.0.0', copyright: '© 2026 Matthew Burnett', os: 'windows', arch: 'amd64', hostname: 'DEMO-PC', capture: { backend: 'demo', mode: 'full', privileged: false, events: 42000, lost: 0 }, canElevate: false, dataDir: 'PacketTrail\\data', dbPath: 'PacketTrail\\data\\packettrail-demo.db', dbSize: 1.1e6, geo: { city: true, cityDate: '2026-11', asnDate: '2026-11' }, start: now - 2400, totalIn: 1.09e9, totalOut: 89.7e6, rateIn: 5.55e6, rateOut: 462500, listSep: ',', token: 'synthetic-fixture', exportDir: 'PacketTrail\\exports' };

function fixture(url) {
  switch (url.pathname) {
    case '/api/status': return status;
    case '/api/live': return { t: now, totalIn: status.totalIn, totalOut: status.totalOut, rateIn: status.rateIn, rateOut: status.rateOut, series };
    case '/api/apps': return apps;
    case '/api/ips': return ips;
    case '/api/asns': return networks.map((n,i)=>({...ips[i],key:String(n[5]),org:n[6],ips:1})).slice(0,3).concat([
      {...ips[0],key:'5713',asn:5713,org:'Telkom SA',ips:1},
      {...ips[0],key:'scope:LAN',asn:0,org:'LAN',ips:1}
    ]);
    case '/api/asn': {
      const key=url.searchParams.get('key');
      return {key,asn:Number(key)||0,org:key==='5713'?'Telkom SA':'Network',ips:[{...ips[0],ip:'192.0.2.1'}],prefixes:[]};
    }
    case '/api/flows': return Array.from({length:60}, (_,i) => ({...ips[0],ip:'192.0.2.'+(i+1),proto:'UDP',dir:'out',port:443}));
    case '/api/ip': return {...ips[0], ip:url.searchParams.get('ip'), apps:[]};
    case '/api/monitors': return { monitors, suggest: [] };
    case '/api/monitors/series': { const m = monitors[Number(url.searchParams.get('id')) - 1] || monitors[0]; return { step: 2, since: now - 600, now, points: Array.from({ length: 300 }, (_, i) => ({ t: now - 598 + i * 2, sent: 1, recv: 1, min: m.avg * wave(i), avg: m.avg * wave(i), max: m.avg * wave(i), sd: 0 })) }; }
    case '/api/system': return system;
    case '/api/series': return { points: series, step: 1, now, since: now - 300 };
    case '/api/peering': return { own: { asns: [15169,19281], source: 'manual' }, ownPdb: [], networks: [5713,13335].map(asn=>({asn,share:50,common:[{id:1,name:'Cape Town IX'}],pdb:{found:true,name:'Demo',type:'NSP',policy:'Open',ixes:[{id:1,name:'Cape Town IX',speed:1000}]}})), local: 260e6, onNet: 260e6/2+260e6/3, offNet: 520e6 };
    default: return undefined;
  }
}

const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const data = fixture(url);
  if (data !== undefined) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(data)); return; }
  if (url.pathname.startsWith('/api/')) { res.writeHead(404); res.end(); return; }
  const isSite = url.pathname.startsWith('/site/');
  const base = join(root, isSite ? 'docs' : 'internal/web/static');
  const relative = isSite ? url.pathname.slice(6) : url.pathname.slice(1);
  const path = resolve(base, relative || 'index.html');
  if (!path.startsWith(base + sep)) { res.writeHead(403); res.end(); return; }
  try { const bytes = await readFile(path); res.setHeader('Content-Type', mime[extname(path)] || 'application/octet-stream'); res.end(bytes); }
  catch { res.writeHead(404); res.end(); }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const profile = join(root, 'dist', 'qa-browser');
await mkdir(profile, { recursive: true });
await unlink(join(profile, 'DevToolsActivePort')).catch(e => { if (e.code !== 'ENOENT') throw e; });
await mkdir(join(root, 'dist', 'qa'), { recursive: true });
const chrome = spawn(process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--remote-debugging-port=0', '--enable-unsafe-swiftshader', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
const pause = ms => new Promise(r => setTimeout(r, ms));
let socket;
const errors = [];
try {
  let port;
  for (let i = 0; i < 100; i++) { try { port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); break; } catch { await pause(100); } }
  if (!port) throw new Error('Chrome did not expose a debugging port');
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const target = targets.find(t => t.type === 'page');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, 'open');
  const pending = new Map(); let nextId = 0;
  socket.addEventListener('message', event => { const m = JSON.parse(event.data); if (m.id) { const p = pending.get(m.id); if (!p) return; pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); } else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); });
  const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++nextId; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => { const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
  await call('Page.enable'); await call('Runtime.enable');
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('pt.theme', JSON.stringify('dark')); localStorage.setItem('pt.tourSeen', 'true'); localStorage.setItem('pt.view', 'plain');` });
  async function viewport(width, height, theme) {
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
  }
  async function navigate(url) { await call('Page.navigate', { url }); for (let i = 0; i < 80; i++) { await pause(100); if (await evaluate(`document.readyState === 'complete'`)) break; } await pause(1000); }
  async function screenshot(path) { const result = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); await writeFile(path, Buffer.from(result.data, 'base64')); }
  await viewport(1600, 900, 'dark');
  await navigate(baseUrl + '/?notour&tab=apps');
  await evaluate(`(() => {
    const check = (ok, what) => { if (!ok) throw new Error(what); };
    check($('#peakIn').textContent.includes('Peak') && $('#peakOut').textContent.includes('Peak'), 'traffic peaks missing');
    $('#navToggle').click();
    check(document.body.classList.contains('slim-nav'), 'rail did not collapse');
    $('#navToggle').click();
    localStorage.removeItem('pt.compactNav');
    $('#quickTools button').click();
    check(state.tab === 'tools' && kitView === 'ping', 'quick tool failed');
    $('#jumpBtn').click();
    $('#jumpInput').value = 'MTR';
    $('#jumpInput').dispatchEvent(new Event('input'));
    $('#jumpInput').dispatchEvent(new KeyboardEvent('keydown', {key:'Enter'}));
    check(kitView === 'mtr', 'command search failed');
  })()`);
  console.log('Verified traffic peaks, navigation, tool shortcuts and command search');
  await evaluate(`(() => {
    const [a,b]=Array.from(document.querySelectorAll('.hero .metric'),el=>el.getBoundingClientRect());
    if(Math.abs(a.top-b.top)>2 || a.right>b.left) throw Error('stacked metrics');
    setTab('ips');
  })()`);
  await pause(1100);
  await evaluate(`(() => {
    document.querySelector('[data-pin-ip]').click();
    if (!document.querySelector('#ipActions') || tables.ips.pauseReason !== 'pin') throw Error('pin failed');
    document.querySelector('[data-unpin]').click();
    if(tables.ips.pauseReason) throw Error('unpin failed');
  })()`);
  console.log('Verified side-by-side traffic and pin/unpin');
  // A busy game can drop out of the visible top 500 between polls.
  await navigate(baseUrl + '/?notour&tab=apps');
  await evaluate(`(async () => {
    const check = (ok, what) => { if (!ok) throw new Error(what); };
    const {apps, flows, ips} = tables;
    const game = apps.tbody.rows[0];
    game.click();
    await loadFlows();
    const row = flows.tbody.rows[5];
    const key = row.dataset.key;
    const ip = flows.ents.get(key).row.ip;
    const next = Array.from({length:600}, (_,i) => ({...flows.rows[0], ip:'198.51.'+Math.floor(i/250)+'.'+(i%250+1), total:i+1}));
    row.dispatchEvent(new PointerEvent('pointermove', {bubbles:true}));
    flows.setRows(next);
    check(row.isConnected && flows.tbody.rows[5] === row, 'Pointer target moved');
    await flows.toggle(key);
    const panel = row.nextElementSibling.querySelector('.xpanel');
    // The row can open with a loading placeholder after 160 ms on a busy PC.
    for (let i = 0; i < 100 && !panel._diag && panel.isConnected; i++) await sleep(20);
    check(panel._diag, 'Diagnostics failed to load: ' + panel.innerText.slice(0, 200));
    const diag = panel._diag;
    check(diag.ip === ip && panel.querySelector('.diag-target [data-copy]').dataset.copy === ip, 'Wrong copy target');
    state.status.token = 'fixture';
    window.EventSource = class extends EventTarget { constructor(url){ super(); this.url=url; } close(){} };
    diag.setKind('ping');
    diag.runBtn.click();
    diag.runBtn.focus();
    const y = diag.runBtn.getBoundingClientRect().top;
    flows.setRows([]);
    apps.setRows([]);
    flows.setRows(next);
    await flows.refreshExpanded();
    check(game.isConnected && flows.tbody.rows[5] === row && document.activeElement === diag.runBtn &&
      diag.runBtn.getBoundingClientRect().top === y && diag.running &&
      new URL(diag.es.url,location.href).searchParams.get('ip') === ip, 'Lost diagnostic focus');
    flows.collapse();
    await Promise.resolve();
    check(!diag.running && flows.rows === next && apps.pauseReason === 'details', 'Did not resume latest connections');
    flows.pauseButton.click();
    flows.setRows([]);
    const snapshot = flows.csv(',');
    await flows.toggle(flows.tbody.rows[0].dataset.key);
    flows.collapse();
    await Promise.resolve();
    check(flows.rows === next && snapshot.includes('198.51.') && flows.pauseReason === 'manual', 'Lost manual snapshot');
    flows.pauseButton.click();
    check(!flows.rows.length, 'Resume did not apply latest batch');
    closeApp();
    check(!apps.pauseReason && !apps.rows.length, 'App list stayed paused');
    setTab('ips');
    await loadIPs();
    const address = ips.tbody.rows[0].dataset.key;
    await ips.toggle(address);
    ips.setRows([]);
    check(ips.sheetPanel._diag.ip === address && inspector.owner === ips, 'Inspector lost its target');
    ips.collapse();
    await Promise.resolve();
    check(!ips.rows.length && !ips.pauseReason, 'Remote IPs did not resume');
    const period = state.period;
    setTab('peering');
    await loadASNs();
    const net=tables.asns;
    showPeerSummary(true);
    $('#ownToggle').click();
    check(!$('#peerTop').hidden,'Network controls');
    $('#ownToggle').click();
    $('#peerSummary').click();
    check($('#networkSummary').hidden,'Hide network summary');
    $('#peerSummary').click();
    check(state.tab==='asns' && networkView==='peering' && net.filtered().length===2,'Legacy Peering link');
    for (const [preset,col] of [['overview','total'],['performance','rateIn'],['peering','policy']]) {
      document.querySelector('#networkViews [data-value='+preset+']').click();
      check(net.visible().some(c=>c.key===col),'Missing preset column '+col);
      check(net.filtered().length===(preset==='peering'?2:5),'Incorrect network scope');
    }
    $('#exchangeToggle').click();
    check($('#exchangeMap').textContent.includes('Cape Town IX'),'Missing exchange');
    $('#exchangeToggle').click();
    await net.toggle('5713');
    const pane=net.sheetPanel;
    pane.querySelector('[data-network-section=peering]').click();
    check(pane.querySelector('[data-sec=ixes]').textContent.includes('Cape Town IX'),'Missing peering information');
    pane.querySelector('[data-network-section=ips]').click();
    pane.querySelector('[data-peer-ips]').click();
    check(state.tab === 'ips' && state.period === period && !inspector.owner, 'Peering navigation');
    const search = document.querySelector('input.filter[data-table="ips"]');
    check(search.value === 'AS5713' && !search.nextElementSibling.hidden, 'Network filter missing');
    const rows = [{ip:'192.0.2.1',asn:5713}, {ip:'192.0.2.2',asn:57130,host:'as5713.example'}];
    ips.setRows(rows);
    check(ips.filtered().length === 1 && ips.filtered()[0].ip === rows[0].ip, 'ASN matched unrelated IPs');
    search.nextElementSibling.click();
    check(ips.filtered().length === 2, 'Could not clear ASN filter');
    await $('#backNetwork').onclick();
    check(net.expanded==='5713' && networkView==='peering' && networkSection==='ips','Return from Remote IPs');
    net.collapse();
    setNetworkView('overview');
  })()`);
  console.log('Verified held traffic tables, copy target, diagnostic focus and resume');
  // Exercise real pointer capture, sorting isolation and saved widths.
  await navigate(baseUrl + '/?notour&tab=apps');
  const gripSelector = '#t-apps th[data-key=name] .column-grip';
  const readWidth = () => evaluate(`document.querySelector('${gripSelector}').parentElement.getBoundingClientRect().width`);
  const boxes=()=>evaluate("Array.from(document.querySelectorAll('#t-apps th'),th=>[th.offsetLeft,th.offsetWidth])");
  const initial=await boxes();
  const before = await readWidth();
  const sort = await evaluate('JSON.stringify(tables.apps.sort)');
  const {x,y} = await evaluate(`(() => {
    const r = document.querySelector('${gripSelector}').getBoundingClientRect();
    return {x:r.x+5,y:r.y+r.height/2};
  })()`);
  await call('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
  await call('Input.dispatchMouseEvent',{type:'mouseMoved',x:x+32,y,button:'left',buttons:1});
  await call('Input.dispatchMouseEvent',{type:'mouseReleased',x:x+32,y,button:'left',clickCount:1});
  const after=await boxes();
  const idx=await evaluate("document.querySelector('#t-apps th[data-key=name]').cellIndex");
  if(after.slice(idx+1).some(([x,w],i)=>Math.abs(initial[idx+1+i][0]+32-x)>1 || Math.abs(initial[idx+1+i][1]-w)>1)) throw Error('Column drift');
  if (Math.abs(await readWidth()-before-32)>1 || sort !== await evaluate('JSON.stringify(tables.apps.sort)')) throw Error('Column drag or accidental sort');
  await navigate(baseUrl + '/?notour&tab=apps');
  if (Math.abs(await readWidth()-before-32)>1) throw Error('Widths lost on reload');
  await evaluate(`document.querySelector('${gripSelector}').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}))`);
  if (Math.abs(await readWidth()-before-24)>1) throw Error('Keyboard column resize');
  await evaluate("openColumns(tables.apps,'Application');$('#resetColumns').click();$('#columnsDialog form').requestSubmit()");
  if (Math.abs(await readWidth()-before)>1) throw Error('Reset widths');
  console.log('Verified pointer and keyboard resizing, persistence, sort isolation and reset');
  // Check adaptive columns with a live inspector and a long process list.
  await navigate(baseUrl + '/?notour&tab=apps');
  await evaluate('(async()=>{tables.apps.tbody.rows[0].click();await loadFlows()})()');
  for (const width of [1100, 1368, 1920]) {
    await viewport(width, 900, 'dark');
    await pause(300);
    await evaluate(`for (const t of [tables.apps, tables.flows]) {
      if (t.wrap.scrollWidth > t.wrap.clientWidth + 1) throw Error('Horizontal overflow in ' + t.id);
      if (!t.visible().some(c => c.key === t.sort.key)) throw Error('Missing sort field');
    }`);
  }
  await evaluate(`(() => {
    for (const fit of [false,true]) {
      openColumns(tables.flows,'Endpoint');
      const buttons = [...document.querySelectorAll('#columnPresets button')];
      buttons.find(b => b.textContent === (fit ? 'Fit to width' : 'All')).click();
      $('#columnsDialog form').requestSubmit();
      if (tables.flows.fit !== fit) throw Error('Column preset');
    }
    closeApp();
    setTab('system');
  })()`);
  await pause(400);
  await evaluate(`(() => {
    $('#systemViews [data-value=procs]').click();
    const t = tables.procs;
    t.setRows(Array.from({length:150},(_,i)=>({...t.rows[0],name:'Game'+i,path:'/game/'+i,pid:i+11,cpu:1,mem:1024})));
    t.render(true);
    t.wrap.scrollTop = 250;
    const system = $('#tab-system');
    if (t.wrap.scrollTop !== 250 || system.scrollHeight > system.clientHeight + 1) throw Error('Process scrolling');
    showSystemView('overview');
    setTab('tools');
    openHelp();
    if (!$('#helpToolList dd') || !$('#helpNav [data-help=tools][aria-current=true]')) throw Error('Tools help');
    $('#help').close();
  })()`);
  console.log('Verified responsive columns, process scrolling and contextual help');
  await viewport(3440, 1376, 'dark');
  await navigate(baseUrl + '/?notour&tab=apps');
  await evaluate(`(async()=>{
    const original = window.fetch;
    let limits = [];
    window.fetch = async (url,opts) => {
      if (url === '/api/traffic-limits/reset') {
        limits = limits.filter(l => l.id !== JSON.parse(opts.body).id);
        return Response.json({});
      }
      if (url === '/api/traffic-limits') return Response.json(limits);
      return original(url,opts);
    };
    try {
      const table = tables.apps;
      await refreshUploadRules();
      const before = table.el.offsetWidth;
      if (before < 3000) throw Error('Expected full-width Applications table');
      limits = [{id:'chrome.exe',path:'chrome.exe',totalKbps:5000}];
      await refreshUploadRules();
      $('#appMenuManage').click();
      for (let i=0; i<50 && !activeLimits.querySelector('button'); i++) await sleep(20);
      activeLimits.querySelector('li:last-child button:last-child').click();
      for (let i=0; i<50 && updatingLimits; i++) await sleep(20);
      if (updatingLimits || uploadLimits.size || limits.length) throw Error('Reset failed');
      $('#limitsApplications').click();
      await sleep(350);
      const after = table.el.offsetWidth;
      if (before !== after) throw Error('Applications width after reset: '+before+' -> '+after);
    } finally { window.fetch = original; }
  })()`);
  await viewport(1600, 900, 'dark');
  await navigate(baseUrl + '/?notour&tab=system');
  await evaluate(`(async()=>{
    const original = window.fetch, requests = [];
    const status = state.status;
    try {
      window.fetch = (url,opts) => {
        if (!String(url).includes('/api/system/end-process')) return original(url,opts);
        requests.push(JSON.parse(opts.body));
        return Promise.resolve(new Response('{}'));
      };
      state.status = {...status,os:'windows',capture:{backend:'fixture'}};
      showSystemView('procs');
      const t = tables.procs;
      const members = [101,102,103].map(pid=>({...t.rows[0],pid,name:'Game.exe',path:'/game',created:String(pid+1000)}));
      t.setRows(members);
      t.render(true);
      const menu = () => {
        t.tbody.querySelector('tr[data-key]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true}));
        if (processMenu.hidden) throw Error('Missing group action');
        $('#endProcessMenu').click();
      };
      menu();
      if (!$('#endProcessIdentity').textContent.includes('101, 102, 103')) throw Error('Wrong group');
      processDialog.close('cancel');
      await sleep(80);
      if (requests.length) throw Error('Cancel failed');
      menu();
      t.setRows([{...members[0],pid:999}]);
      processDialog.close('end');
      await sleep(100);
      if (requests.length!==3 || requests.some((p,i)=>p.pid!==101+i || p.created!==String(1101+i))) throw Error('Wrong PID or creation time');
      state.status = {...status,os:'darwin',appLimits:true,capture:{backend:'nettop'}};
      t.setRows(members);
      t.render(true);
      menu();
      if ($('button[value=force]',processDialog).hidden) throw Error('Missing Force quit');
      processDialog.close('force');
      await sleep(100);
      if (requests.length!==6 || requests.slice(3).some((p,i)=>!p.force || p.pid!==101+i)) throw Error('Wrong force quit targets');
      setupLimitUI();
      if ($('#limitDownField').hidden || $('#limitTotalField').hidden || $('#resetLimitsTitle').textContent.includes('upload')) throw Error('Mac limit fields');
      limitUnit.value='Mbps';
      limitUnit.onchange();
      $('#limitDown').value='5';
      $('#limitTotal').value='7';
      limitRate.value='3';
      limitUnit.value='Kbps';
      limitUnit.onchange();
      const cap=readLimit();
      if (cap.kbps!==3000 || cap.downKbps!==5000 || cap.totalKbps!==7000) throw Error('Mac limit conversion');
      state.status = {...status,os:'windows',appLimits:true,capture:{backend:'etw'}};
      delete limitDialog.dataset.full;
      setupLimitUI();
      showLimit(cap);
      if (!$('#limitHelp').textContent.includes('WinDivert') || $('#appMenuLimit').textContent !== 'Set bandwidth limits'
          || $('#limitDownField').hidden || $('#limitTotalField').hidden || JSON.stringify(readLimit()) !== JSON.stringify(cap))
        throw Error('Windows bandwidth dialog');
      showLimit({});
      if (!$('#limitRemove').disabled || Object.values(readLimit()).some(Boolean)) throw Error('Windows limit reset');
    } finally { window.fetch = original; state.status = status; }
    setTab('tools');
    showToolkit('speed');
    const picker = $('#speedServer + button');
    picker.click();
    const choices = $('#picker-speedServer');
    if (!choices.matches(':popover-open')) throw Error('Server selector');
    choices.lastElementChild.click();
    if ($('#speedCustom').hidden) throw Error('Custom server');
    picker.click();
    choices.firstElementChild.click();
    directoryAt = Date.now();
    showToolkit('globalping');
    const raw = 'PING dns9.quad9.net (9.9.9.9) 56(84) bytes of data.\\n64 bytes from 9.9.9.9: icmp_seq=1 ttl=57 time=2.08 ms\\n64 bytes from 9.9.9.9: icmp_seq=2 ttl=57 time=1.87 ms\\n\\n--- 9.9.9.9 ping statistics ---\\n2 packets transmitted, 2 received, 0% packet loss';
    const response = {kind:'ping',target:'9.9.9.9'};
    if ($('#compareForm details.kit-note') || !$('#compareForm .global-privacy')) throw Error('Globalping disclosure');
    const term = probeTerminal(response,'Cape Town · ZA · RSAWEB','finished',raw);
    const err = probeTerminal(response,'Cape Town · ZA · Rackzar','failed','Timeout <img> '+ 'a'.repeat(300));
    $('#compareResults').replaceChildren(term,err);
    term.open = err.open = true;
    if ($('pre',term).textContent !== raw || !$('.term-reply',term) || !$('.term-error',err) || $('img',err) || err.scrollWidth>err.clientWidth+1) throw Error('Terminal formatting');
    const saveCopy = copyText;
    let copied;
    try {
      copyText = async text => {copied=text;return true};
      await $('button',term).onclick();
      if (copied!==raw) throw Error('Raw output changed');
    } finally { copyText=saveCopy; }
    err.open = false;
    const table = document.createElement('table');
    table.className = 'mini';
    table.innerHTML = '<thead><tr><th>Source</th><th>Avg RTT</th><th>Loss</th></tr></thead><tbody><tr><td>Cape Town · ZA · RSAWEB</td><td>1.98 ms</td><td>0%</td></tr></tbody>';
    term.before(table);
    for (const theme of ['light','dark']) {
      applyTheme(theme,false);
      const style = getComputedStyle(term), ref = getComputedStyle(table);
      if (style.backgroundColor !== ref.backgroundColor || style.borderTopColor !== ref.borderTopColor ||
          getComputedStyle($('summary',term)).backgroundColor !== getComputedStyle($('th',table)).backgroundColor ||
          $('summary i',term)) throw Error('Probe theme mismatch in '+theme);
    }
    applyTheme('dark',false);
    $('#compareTarget').value = response.target;
    directory = suggestedProbes.map((p,i)=>({...p,online:5+i})); directoryState = 'ready'; renderProbeChoices();
    Array.from(document.querySelectorAll('#probeChoices button')).find(b=>b.textContent.includes('Cape Town')).click();
    const savedFetch = window.fetch;
    try {
      window.fetch = async () => Response.json({...response,requested:3,local:[12,13],remote:['RSAWEB','Rackzar','Vox'].map((network,i)=>({
        probe:{city:'Cape Town',country:'ZA',network},result:{status:'finished',stats:{rcv:2,avg:1.98+i,loss:0},rawOutput:i ? '2 received, 0% packet loss' : raw}
      }))});
      await $('#compareForm').onsubmit({preventDefault(){}});
      if (!$('#compareResults').textContent.includes('This PC') || $('.comparison-output').getBoundingClientRect().left <= $('.comparison-setup').getBoundingClientRect().left) throw Error('Comparison results layout');
    } finally {window.fetch = savedFetch;}
  })()`);
  await pause(2900);
  await screenshot(join(root,'docs','assets','globalping-dark.png'));

  console.log('Verified group snapshot and cancellation with mock requests, terminal formatting and copying');
  await navigate(baseUrl + '/?notour&tab=monitors');
  await evaluate(`(() => {
    const card = $('.mon-card'), timeline = $('.mon-timeline',card);
    if (!($('.mon-spark path',card) instanceof SVGPathElement) || !$('.mon-spark path',card).getTotalLength()) throw Error('Missing monitor trace');
    const sample = { ...monState.list[0], health: 'warn', avg: 2.76, max: 76, loss: 0 };
    if (monitorStatus(sample) !== 'Latency spike · 76.0 ms (5 min)' ||
        monitorStatus({...sample, loss: 1.5}) !== '1.5% loss (5 min)' ||
        monitorStatus({...sample, health: 'bad', last: -1}) !== 'No reply' ||
        monitorStatus({...sample, health: 'bad', loss: 20}) !== '20.0% loss (5 min)') throw Error('Incorrect monitor warning');
    applyTheme('light', false);
    fillMonCard(card, {...sample, loss: 1.5});
    const warning = getComputedStyle($('.mon-stats .warn',card));
    if (warning.backgroundColor !== 'rgba(0, 0, 0, 0)' || warning.boxShadow !== 'none') throw Error('Highlighted loss reading');
    fillMonCard(card, monState.list[0]);
    applyTheme('dark', false);
    const open = () => timeline.getAttribute('aria-hidden') === 'false';
    $('.mon-stats .val',card).click();
    if (!open()) throw Error('Stats did not expand timeline');
    $('.mon-name',card).click();
    if (open()) throw Error('Name did not close timeline');
    $('.mon-summary',card).click();
    $('.mon-actions',card).click();
    if (!open() || !$('.mon-chart',card).clientHeight) throw Error('Timeline action conflict');
  })()`);
  console.log('Verified monitor timeline toggle');
  for (const tab of ['apps', 'ips', 'asns', 'monitors', 'system']) {
    await navigate(`${baseUrl}/?notour&tab=${tab}`);
    await evaluate(`applyTheme('dark', false)`);
    if (tab === 'asns') await evaluate("setNetworkView('overview');showPeerSummary(true)");
    if (tab === 'monitors') await evaluate("document.querySelector('.mon-summary').click()");
    await pause(500);
    await screenshot(join(root, 'docs', 'assets', `${tab}-dark.png`));
    if (tab === 'apps') { await screenshot(join(root, 'docs', 'assets', 'overview-dark.png')); await evaluate(`applyTheme('light', false)`); await pause(500); await screenshot(join(root, 'docs', 'assets', 'apps-light.png')); }
    console.log(`Captured ${tab} dashboard with synthetic fixtures`);
  }
  // Reproduce narrow ASN bands with long organisation names in the actual renderer.
  await navigate(`${baseUrl}/?notour&tab=tools`);
  const pathChecks = await evaluate(`(() => {
    document.querySelector('[data-kit=mtr]').click();
    const make = (ttl, addr, extra = {}) => ({ttl, addr, host: '', sent: 10, recv: 10, loss: 0, avg: 12, best: 10, worst: 14, ...extra});
    const hops = [make(1, '192.168.50.1', {scope: 'private', zone: 'lan'}), make(2, '192.168.1.1', {scope: 'private', zone: 'lan'}), make(3, '10.123.16.1', {scope: 'private', zone: 'lan'}), make(4, '203.0.113.4', {asn: 61092, asOrg: '123 Network Organisation With A Very Long Name'}), make(5, '203.0.113.5', {asn: 36994, asOrg: 'Vodacom Network Organisation With A Very Long Name'}), make(6, '203.0.113.6', {asn: 8075, asOrg: 'Microsoft Corporation'})];
    const panel = document.querySelector('#toolPanel');
    document.querySelector('#toolEmpty').hidden = true;
    panel.hidden = false;
    panel.innerHTML = '<section class="card"><div class="card-label">MTR · synthetic path preview</div>' + pathStrip({target:'203.0.113.6', reached:true, hops}) + '</section>';
    const bands = [...panel.querySelectorAll('.path-band')];
    const labels = bands.map(b => b.querySelector('.band-label').textContent);
    const titles = bands.map(b => b.querySelector('title').textContent);
    if (JSON.stringify(labels) !== JSON.stringify(['Your LAN','AS61092','AS36994','AS8075'])) throw new Error('Unexpected path labels: ' + labels.join(','));
    if (!titles[1].includes(hops[3].asOrg) || !titles[2].includes(hops[4].asOrg)) throw new Error('Full organisation missing from hover title');
    for (const b of bands) { const t=b.querySelector('text').getBBox(), r=b.querySelector('rect'); if (t.x+t.width > Number(r.getAttribute('x'))+Number(r.getAttribute('width'))-5) throw new Error('Band label overflows its rectangle'); }
    const probe = document.createElement('div');
    probe.innerHTML = pathStrip({target:'203.0.113.9', hops:[make(1,'10.0.0.1',{scope:'private',zone:'provider',inAsn:4294967295,inOrg:'Provider <Research> & Transit'}),make(2,'203.0.113.9',{asn:8075,asOrg:'Microsoft Corporation'})]});
    if (probe.querySelector('.band-label').textContent !== 'AS4294967295') throw new Error('Inferred provider ASN was shortened');
    if (!probe.querySelector('title').textContent.includes('Provider <Research> & Transit')) throw new Error('Provider organisation tooltip was lost or escaped incorrectly');
    return {labels, titles, inferredAsn: true, organisationsPreserved: true, labelsFit: true};
  })()`);
  await screenshot(join(root, 'dist', 'qa', 'path-labels.png'));
  await writeFile(join(root, 'dist', 'qa', 'path-checks.json'), JSON.stringify(pathChecks, null, 2));
  console.log('Path labels and complete organisation tooltips verified:', JSON.stringify(pathChecks.labels));
  const scrollChecks = await evaluate(`(() => {
    const panel = document.querySelector('#toolPanel');
    panel.innerHTML = '<div id="scroll-regression" style="width:320px"></div>';
    const diag = new Diag(document.querySelector('#scroll-regression'), '203.0.113.20');
    const hops = Array.from({length:20}, (_, i) => ({ttl:i+1,addr:'203.0.113.'+(i+1),asn:64500+i,asOrg:'Example Network',sent:10,recv:10,loss:0,last:12,avg:12,best:10,worst:14,stdev:1}));
    for (const kind of ['mtr', 'trace']) {
      diag.setKind(kind);
      diag.data = {kind,target:'203.0.113.20',hops,rounds:10};
      diag.running = true;
      diag.render();
      const path = diag.body.querySelector('.path-strip');
      const table = diag.body.querySelector('.diag-scroll');
      if (path.scrollWidth <= path.clientWidth || table.scrollWidth <= table.clientWidth) throw new Error('Fixture must overflow '+[path.clientWidth,path.scrollWidth,table.clientWidth,table.scrollWidth]);
      for (const x of [240, 80, 300, 0]) {
        path.scrollLeft = x; table.scrollLeft = x;
        const before = [path.scrollLeft, table.scrollLeft];
        for (let round=0; round<3; round++) {
          diag.data.rounds++;
          hops.forEach(h => { h.sent++; h.recv++; });
          diag.render();
          if (diag.body.querySelector('.path-strip') !== path || diag.body.querySelector('.diag-scroll') !== table) throw new Error('Live refresh replaced scroll containers');
          if (path.scrollLeft !== before[0] || table.scrollLeft !== before[1]) throw new Error('Live refresh reset horizontal scrolling');
          if (!table.textContent.includes(String(hops[0].sent))) throw new Error('Statistics stopped updating');
        }
      }
      path.scrollLeft = 200; table.scrollLeft = 100;
      diag.finish('Completed');
      if (path.scrollLeft !== 200 || table.scrollLeft !== 100) throw new Error('Completion reset scrolling');
      diag.setKind(kind);
      if (diag.body.querySelector('.path-strip')) throw new Error('New diagnostic retained old results');
    }
    return {mtr:true, traceroute:true, containersPreserved:true, resultsUpdate:true};
  })()`);
  await writeFile(join(root, 'dist', 'qa', 'scroll-checks.json'), JSON.stringify(scrollChecks, null, 2));
  console.log('Live diagnostic scrolling verified:', JSON.stringify(scrollChecks));
  await evaluate(`(() => {
    const panel = $('#toolPanel');
    panel.innerHTML = '<div class="xdiag"></div>';
    const diag = new Diag($('.xdiag',panel),'203.0.113.6',443,{kind:'mtr'});
    for (const kind of ['ping','tcp','trace','mtr']) {
      diag.setKind(kind);
      const route = kind==='trace'||kind==='mtr';
      const hops = Array.from({length:6},(_,i)=>({ttl:i+1,addr:'203.0.113.'+(i+1),asn:64500+i,asOrg:'Example Network',sent:10,recv:i===2?9:10,loss:i===2?10:0,last:12,avg:12,best:10,worst:14,stdev:1}));
      diag.data={kind,target:diag.ip,...(route?{hops,rounds:10}:{sent:2,recv:1,loss:50,port:kind==='tcp'?443:0,samples:[{seq:1,rtt:1.5},{seq:2,rtt:-1,status:'Timeout'}]})};
      diag.render();
      const pre = $('.diag-terminal pre',panel);
      if (!pre || !diag.text().includes(pre.textContent.replaceAll('\\n','\\r\\n'))) throw Error('Terminal copy '+kind);
      if (route) {
        const [header,...rows] = pre.textContent.split('\\n');
        if (rows.some(row => row.indexOf('AS') !== header.indexOf('Hostname / Network'))) throw Error('Network alignment '+kind);
        const end = label => header.indexOf(label)+label.length;
        if (rows[0].slice(end('Snt')-2,end('Snt')) !== '10' || rows[0].slice(end('StDev')-4,end('StDev')) !== '1.00') throw Error('Numeric alignment '+kind);
      }
      const path = $('.path-strip',panel);
      const pos = () => diag.formatBtn.getBoundingClientRect();
      const initial = pos();
      if (!initial.width) throw Error('Invisible format control');
      diag.statusEl.textContent = 'Running · round 10';
      diag.formatBtn.click();
      if (Math.abs(pos().x-initial.x)>1 || Math.abs(pos().y-initial.y)>1) throw Error('Moving format control '+kind);
      if (!$(route?'.hops':'.diag-last',panel)) throw Error('Missing alternative '+kind);
      diag.formatBtn.click();
      if (!$('.diag-terminal',panel) || path!==$('.path-strip',panel)) throw Error('View switch '+kind);
    }
    diag.finish('Completed');
    $('.diag-terminal',panel).scrollIntoView({block:'center'});
  })()`);
  console.log('Verified all four terminal views, copy text, chart and table controls');
  await evaluate(await readFile(join(root, 'tools', 'wvrun', 'map-regression.js'), 'utf8'));
  const mapChecks = await evaluate('packetTrailRegression()');
  await evaluate("document.querySelector('.route-map').scrollIntoView({block:'start'})");
  await screenshot(join(root, 'dist', 'qa', 'route-map-dark.png'));
  await evaluate("applyTheme('light', false)");
  await screenshot(join(root, 'dist', 'qa', 'route-map-light.png'));
  await viewport(390, 844, 'light');
  await evaluate("document.querySelector('.route-map').scrollIntoView({block:'start'})");
  await screenshot(join(root, 'dist', 'qa', 'route-map-mobile.png'));
  await writeFile(join(root, 'dist', 'qa', 'map-checks.json'), JSON.stringify(mapChecks,null,2));
  console.log('Map and PeeringDB error/recovery checks passed', mapChecks);
  status.update = { version: '1.5.0', available: true, notes: 'A safer update flow.\n<script>Release notes stay text</script>', checking: false, downloading: false, downloaded: 0, size: 123456, assetReady: true };
  await viewport(1100, 800, 'dark');
  await navigate(`${baseUrl}/?notour&tab=apps`);
  const updateCheck = await evaluate(`(() => {
    const banner = document.querySelector('#updateBanner');
    document.querySelector('#updateView').click();
    const notes = document.querySelector('#updateNotes');
    return { visible: !banner.hidden, settingsOpen: document.querySelector('#settings').open, notes: notes.textContent, injected: !!notes.querySelector('script'), button: document.querySelector('#updateDownload').textContent };
  })()`);
  if (!updateCheck.visible || !updateCheck.settingsOpen || updateCheck.injected || !updateCheck.notes.includes('<script>') || updateCheck.button !== 'Download update') throw new Error('Update notice or release notes failed: ' + JSON.stringify(updateCheck));
  await screenshot(join(root, 'dist', 'qa', 'update-desktop.png'));
  await viewport(390, 844, 'dark');
  const mobileUpdate = await evaluate(`(() => { const b=document.querySelector('#updateBanner').getBoundingClientRect(); return {right:b.right, width:innerWidth, notes:document.querySelector('#updateNotes').textContent}; })()`);
  if (mobileUpdate.right > mobileUpdate.width + 1) throw new Error('Update banner overflows mobile viewport: ' + JSON.stringify(mobileUpdate));
  await screenshot(join(root, 'dist', 'qa', 'update-mobile.png'));
  console.log('Update notice and escaped release notes verified:', JSON.stringify(updateCheck));
  status.update = undefined;
  const checks = [];
  for (const [width, height, name] of [[1440, 1000, 'desktop'], [390, 844, 'mobile']]) {
    await viewport(width, height, 'dark');
    await navigate(baseUrl + '/site/');
    await screenshot(join(root, 'dist', 'qa', `website-${name}.png`));
    checks.push(await evaluate(`(() => { const donate = document.querySelector('.donate-header'); return {width: innerWidth, overflow: document.documentElement.scrollWidth > innerWidth, title: document.title, brokenImages: [...document.images].filter(i => i.complete && i.naturalWidth === 0).map(i => i.src), donation: [...document.links].some(a => a.href.includes('paypal.me/matthewbrianburnett')), headerDonate: !!donate && !donate.hidden && donate.href === 'https://github.com/sponsors/mattbrianb' && document.querySelector('.donate .primary')?.href === donate.href && donate.getBoundingClientRect().right <= innerWidth, branding: document.body.innerText.includes('Packet Trail')}; })()`));
    await evaluate(`(() => {
      for (const b of document.querySelectorAll('[data-demo]')) {
        if (!document.querySelector('#peakDown').textContent.includes('Peak')) throw Error('Missing demo peaks');
        b.click();
        if (b.getAttribute('aria-pressed')!=='true') throw Error('Demo navigation');
        if (b.dataset.demo === 'ips') {
          document.querySelector('.pin-address').click();
          document.querySelector('#samplePin button').click();
          if (!document.querySelector('#samplePin span').textContent.includes('reply')) throw Error('Pinned IP demo');
          document.querySelector('#samplePin button:last-of-type').click();
        }
        if (b.dataset.demo === 'system') {
          document.querySelector('[data-sort="2"]').click();
          if (!document.querySelector('[data-panel="system"] tbody tr').textContent.includes('chrome.exe')) throw Error('Memory sort');
        }
        if (b.dataset.demo === 'map') {
          for (const preset of ['Overview','Performance','Peering']) {
            document.querySelector('[data-preset="'+preset+'"]').click();
            if (!document.querySelector('#demoNetworks tbody')) throw Error('Network presets');
          }
          document.querySelector('[data-network="13335"]').click();
          document.querySelector('[data-section="Remote IPs"]').click();
          document.querySelector('[data-view-asn="13335"]').click();
          const shown = () => document.querySelectorAll('[data-sample-asn]:not([hidden])');
          if (shown().length !== 1 || shown()[0].dataset.sampleAsn !== '13335' || !shown()[0].offsetWidth) throw Error('Demo ASN filter');
          document.getElementById('demoClearAsn').click();
          if (shown().length !== 3) throw Error('Demo clear filter');
          document.getElementById('demoNetworksBack').click();
          document.querySelector('[data-dismiss]').click();
        }
        if (b.dataset.demo === 'tools') {
          document.getElementById('demoSwitch').click();
          document.getElementById('demoPing').click();
          if (!document.getElementById('samplePing').offsetWidth) throw Error('Sample comparison');
          document.getElementById('demoSpeed').click();
        }
      }
      document.querySelector('[data-demo=apps]').click();
    })()`);
    await evaluate(`(async () => {
      for (const button of document.querySelectorAll('.expand-capture')) {
        button.click();
        const dialog = document.querySelector('.capture-view');
        await dialog.querySelector('img').decode();
        dialog.close();
      }
    })()`);
    const toggles = await evaluate(`[...document.querySelectorAll('.seg button')].map(b=>({text:b.textContent.trim(), value:b.dataset.reg}))`);
    console.log(name, JSON.stringify(checks.at(-1)), JSON.stringify(toggles));
    await evaluate(`document.querySelector('.seg button:last-child').click()`);
    const engineer = await evaluate(`document.documentElement.dataset.reg`);
    if (engineer !== 'eng') throw new Error('Engineer view toggle failed');
  }
  await viewport(1440, 1000, 'light');
  await navigate(baseUrl + '/site/');
  await screenshot(join(root, 'dist', 'qa', 'website-light.png'));
  if (checks.some(c => c.overflow || c.brokenImages.length || !c.donation || !c.headerDonate || !c.branding)) throw new Error('Website layout or content check failed: ' + JSON.stringify(checks));
  if (errors.length) throw new Error('Browser errors: ' + errors.join('\n'));
  await writeFile(join(root, 'dist', 'qa', 'checks.json'), JSON.stringify({ checks, errors }, null, 2));
  console.log('Dashboard captures and desktop/mobile website checks passed.');
  await call('Browser.close');
} finally {
  socket?.close();
  chrome.kill();
  server.close();
}
