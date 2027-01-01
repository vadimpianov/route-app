const V="r-7510af844bf0",LIB="lib",CDN=["cdn.jsdelivr.net","tessdata.projectnaptha.com"],OSM="vector.openstreetmap.org",TILES="tiles";
// библиотека карты большая и с версией в имени: лежит в LIB и не качается заново с каждой выкладкой
const MAP=["map1-font-noto_sans_bold-0-255.pbf","map1-font-noto_sans_bold-1024-1279.pbf","map1-font-noto_sans_bold-256-511.pbf","map1-font-noto_sans_bold-8192-8447.pbf","map1-font-noto_sans_bold-8448-8703.pbf","map1-font-noto_sans_regular-0-255.pbf","map1-font-noto_sans_regular-1024-1279.pbf","map1-font-noto_sans_regular-256-511.pbf","map1-font-noto_sans_regular-8192-8447.pbf","map1-font-noto_sans_regular-8448-8703.pbf","map1-sprite.json","map1-sprite.png","map1-sprite@2x.json","map1-sprite@2x.png","map1-style.json","maplibre-gl-6.23.1.css","maplibre-gl-6.23.1.mjs","maplibre-gl-worker-6.23.1.mjs"];
self.addEventListener("install",e=>{self.skipWaiting();e.waitUntil(caches.open(V).then(c=>c.addAll(["./","add.js","routemap.js","roads.js","roads.json","geo.json","entrances.json"].map(u=>new Request(u,{cache:"reload"})))).then(()=>caches.open(LIB)).then(async c=>{for(const u of MAP)if(!await c.match(u))await c.add(u)}))});
self.addEventListener("activate",e=>e.waitUntil((async()=>{
 // распознавание и шрифт из прошлой копии переносим, чтобы не качать заново
 if(await caches.has("r")){const old=await caches.open("r"),lib=await caches.open(LIB);
  for(const q of await old.keys())if(CDN.includes(new URL(q.url).host))await lib.put(q,await old.match(q))}
 for(const k of await caches.keys())if(k!==V&&k!==LIB&&k!==TILES)await caches.delete(k);
 await self.clients.claim()})()));
self.addEventListener("fetch",e=>{const q=e.request;if(q.method!=="GET")return;const u=new URL(q.url);
 if(u.origin===location.origin){e.respondWith(caches.match(q,{ignoreSearch:true,cacheName:V}).then(async hit=>hit||await caches.match(q,{cacheName:LIB})||fetch(q)))}
 else if(u.host===OSM)e.respondWith(osm(e,q));
 else if(CDN.includes(u.host))e.respondWith(caches.match(q,{cacheName:LIB}).then(hit=>hit||fetch(q).then(r=>{
  if(r.ok||r.type==="opaque"){const k=r.clone();e.waitUntil(caches.open(LIB).then(c=>c.put(q,k)))}return r})))});
// карта: просмотренное храним 7 дней (правила тайлов OSM), без связи отдаём и старое; заранее не качаем
async function osm(e,q){const c=await caches.open(TILES),hit=await c.match(q);
 if(hit&&Date.now()-hit.headers.get("x-at")<6048e5)return hit;
 try{const r=await fetch(q);if(r.ok){const k=r.clone();e.waitUntil((async()=>{const h=new Headers(k.headers);h.set("x-at",Date.now());
   await c.put(q,new Response(await k.blob(),{headers:h}));const all=await c.keys();for(const old of all.slice(0,Math.max(0,all.length-1500)))await c.delete(old)})())}
  return hit&&!r.ok?hit:r}catch(err){if(hit)return hit;throw err}}
