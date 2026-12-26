// Same deterministic checks run in Chromium and native macOS WebKit.
async function packetTrailRegression() {
  const panel=document.querySelector('#toolPanel');
  document.querySelector('#toolEmpty').hidden=true; panel.hidden=false;
  panel.innerHTML='<div class="card" id="map-regression" style="max-width:900px;padding:16px"></div>';
  const diag=new Diag(document.querySelector('#map-regression'),'203.0.113.9');
  diag.setKind('mtr');
  const make=(ttl,lat,lon,extra={})=>({ttl,addr:'203.0.113.'+ttl,lat,lon,asn:64500+ttl,asOrg:'Example Transit',city:['','Cape Town','Unknown','London','New York'][ttl]||'Transit',sent:10,recv:10,last:12,avg:12,best:10,worst:14,stdev:1,loss:0,...extra});
  diag.data={kind:'mtr',target:'203.0.113.9',hops:[make(1,-33.9,18.4),make(2,null,null,{scope:'private'}),make(3,51.5,-.1,{loss:10,best:150,avg:160}),make(4,40.7,-74,{best:200,avg:210})]};
  diag.render();
  diag.body.querySelector('[data-route-view="map"]').click();
  const map=diag.routeMap;
  const assert=(ok,message)=>{if(!ok)throw new Error(message);};
  assert(map.points.length===3,'Private/unknown hop was placed on map');
  assert(map.svg.querySelector('.map-gap'),'Unknown-hop gap was not marked');
  map.el.querySelector('[data-hop="3"]').dispatchEvent(new MouseEvent('click',{bubbles:true}));
  assert(map.el.querySelector('.map-detail').textContent.includes('AS64503'),'Hop details missing');
  map.zoom(.65); const view=map.svg.getAttribute('viewBox');
  diag.data.hops[2].avg=24;diag.render();
  assert(map.svg.getAttribute('viewBox')===view,'Map jumped on refresh');
  assert(map.el.querySelector('.map-detail').textContent.includes('24'),'Live details stopped updating');
  diag.body.querySelector('[data-route-view="path"]').click();
  diag.body.querySelector('[data-route-view="map"]').click();
  assert(diag.routeMap===map && map.svg.getAttribute('viewBox')===view,'View toggle lost zoom');
  const normal=diag.data;
  map.update({hops:[make(1,0,0),make(2,0,179,{best:200}),make(3,0,-179,{best:200}),make(4,95,0)]});
  assert(map.points.length===3,'Zero or invalid coordinates mishandled');
  assert(map.svg.querySelectorAll('.map-lines path').length===3,'Dateline was not split');
  map.update({hops:[make(1,null,null)]});
  assert(map.points.length===0 && map.el.querySelector('.map-caption').textContent.includes('No public'),'Empty map misleading');
  map.update(normal);map.fit();
  const sa=[make(1,-29.7,31.1,{cc:'ZA',best:1.5}),make(2,-26.1,28.2,{cc:'ZA',best:18.2}),make(3,37.4,-122,{cc:'US',best:16.6}),make(4,43.7,-79.4,{cc:'CA',best:16.5}),make(5,37.4,-122,{addr:'8.8.8.8',cc:'US',best:17})];
  const assessed=routeLocations(sa);
  assert(assessed.filter(l=>l.plotted).length===2,'Implausible intercontinental hops plotted');
  assert(assessed[4].status==='anycast' && assessed[4].label.includes('South Africa'),'Anycast region not qualified');
  assert(assessed[2].status==='conflict' && assessed[2].reason.includes('either database'),'Conflict certainty overstated');
  assert(routeLocations([sa[4]])[0].label==='Anycast · site unknown','Anycast guessed a location without route evidence');
  const backbone = [
    make(5,-26.2,28.0,{asn:36994,cc:'ZA',city:'Johannesburg',best:11}),
    make(6,-6.2,106.8,{asn:8075,city:'Jakarta',best:195}),
    make(7,35.2,129.1,{asn:8075,city:'Busan',best:196}),
    make(8,39,-77.5,{asn:8075,city:'Ashburn',best:196}),
    make(9,-33.9,151.2,{asn:8075,city:'Sydney',best:197}),
    make(10,60.7,17.1,{asn:8075,city:'Gävle',best:196}),
  ];
  const screened = routeLocations(backbone);
  assert(screened.filter(l=>l.plotted).length===1,'Misleading backbone locations plotted');
  assert(screened[1].reason.includes('Jakarta'),'Withheld lookup evidence missing');
  const regional = backbone.slice(1,4).map((hop,i)=>({...hop,lat:50+i,lon:4+i}));
  assert(routeLocations(regional).every(l=>l.plotted),'Coherent regional estimates withheld');
  map.update({hops:[...backbone,make(11,51.5,-.1,{asn:64511,best:196})]});
  assert(map.points.length===2 && !map.svg.querySelector('.map-lines path'),'Route connected across an uncertain segment');
  const us=routeLocations([make(1,37,-122,{cc:'US',best:2}),make(2,38,-121,{cc:'US',best:8}),make(3,37,-122,{cc:'US',addr:'8.8.8.8',best:10})]);
  assert(us[2].label.includes('United States'),'Region inference was tied to one country');
  assert(routeLocations([make(1,37,-122,{asn:15169,best:10})])[0].plotted,'An entire ASN was assumed to be anycast');
  assert(routeLocations([make(1,0,0),make(2,50,100,{recv:1,best:1})])[1].plotted,'Insufficient timing evidence was treated as certain');
  assert(!routeLocations([make(1,0,0,{addr:'2606:4700:4700::1111'})])[0].plotted,'IPv6 anycast got a precise pin');
  diag.terminal=false;
  diag.data={kind:'mtr',target:'8.8.8.8',hops:sa};diag.render();
  assert(diag.body.querySelector('.diag-scroll').textContent.includes('Likely South Africa'),'Table and map disagree');
  map.setMode('globe');
  for(let i=0;i<50 && !map.globe.texture;i++) await new Promise(r=>setTimeout(r,50));
  assert(map.globe.texture,'Offline globe outlines failed to load');
  assert(map.svg.hasAttribute('hidden') && !map.globe.canvas.hidden,'Globe mode did not switch surfaces');
  const previousTheme=state.theme;
  applyTheme('dark',false);const darkPixels=map.globe.canvas.toDataURL();
  applyTheme('light',false);assert(map.globe.canvas.toDataURL()!==darkPixels,'Globe theme did not update');
  applyTheme(previousTheme,false);
  const before=map.globe.lon;
  map.globe.canvas.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
  assert(map.globe.lon!==before,'Globe keyboard rotation failed');
  const orientation=map.globe.lon;
  diag.render();assert(map.globe.lon===orientation,'Live refresh reset globe rotation');
  assert(map.globe.project(0,map.globe.lon+180).z<0,'Far hemisphere visible');
  map.selected=5;map.details();
  assert(map.el.querySelector('.map-detail').textContent.includes('Precise pin withheld'),'Missing uncertainty explanation');
  const originalAPI=api, previousPeer=peerState.data;
  try {
    const failure='PeeringDB connection timed out; retrying';
    const row={asn:64500,org:'Example Network',cc:'',share:100,total:100,in:100,out:0,common:[],pending:true,pdb:null};
    const response={own:{asns:[64501],source:'manual'},ownPdb:[],networks:[row],offNet:100,onNet:0,local:0,pdbError:failure};
    api=async path=>path.startsWith('/api/peering?')?response:path.startsWith('/api/asns?')?[{...row,key:'64500'}]:originalAPI(path);
    await loadASNs();
    assert(document.querySelector('#peerOwn').textContent.includes(failure),'Own network hides timeout');
    assert(renderPeer(row).sections.facts.includes(failure),'Network panel hides timeout');
    response.pdbError='';row.pending=false;row.pdb={found:true,name:'Example Network',policy:'Open',ixes:[]};
    await loadASNs();
    assert(renderPeer(row).sections.facts.includes('Example Network'),'Recovery did not display data');
    assert(!document.querySelector('#pdbNote').textContent.includes(failure),'Stale error after recovery');
  } finally {api=originalAPI;peerState.data=previousPeer;}
  return {globe:true,anycast:true,locationConflict:true,map:true,missingLocations:true,dateline:true,liveZoom:true,peeringError:true,peeringRecovery:true};
}
