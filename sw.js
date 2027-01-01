const V="r-5c5461522f9d",LIB="lib",CDN=["cdn.jsdelivr.net","tessdata.projectnaptha.com"];
self.addEventListener("install",e=>{self.skipWaiting();e.waitUntil(caches.open(V).then(c=>c.addAll(["./","add.js","routemap.js","roads.js","roads.json","geo.json","entrances.json"].map(u=>new Request(u,{cache:"reload"})))))});
self.addEventListener("activate",e=>e.waitUntil((async()=>{
 // распознавание и шрифт из прошлой копии переносим, чтобы не качать заново
 if(await caches.has("r")){const old=await caches.open("r"),lib=await caches.open(LIB);
  for(const q of await old.keys())if(CDN.includes(new URL(q.url).host))await lib.put(q,await old.match(q))}
 for(const k of await caches.keys())if(k!==V&&k!==LIB)await caches.delete(k);
 await self.clients.claim()})()));
self.addEventListener("fetch",e=>{const q=e.request;if(q.method!=="GET")return;const u=new URL(q.url);
 if(u.origin===location.origin){e.respondWith(caches.match(q,{ignoreSearch:true,cacheName:V}).then(hit=>hit||fetch(q)))}
 else if(CDN.includes(u.host))e.respondWith(caches.match(q,{cacheName:LIB}).then(hit=>hit||fetch(q).then(r=>{
  if(r.ok||r.type==="opaque"){const k=r.clone();e.waitUntil(caches.open(LIB).then(c=>c.put(q,k)))}return r})))});
