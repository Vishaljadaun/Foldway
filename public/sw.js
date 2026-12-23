// Cache only the static offline notice. File bytes, account pages and API responses stay out of this cache.
const cacheName='foldway-shell-v1';
self.addEventListener('install',event=>event.waitUntil(caches.open(cacheName).then(c=>c.add('/offline.html')).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('fetch',event=>{
  if(event.request.mode==='navigate' && new URL(event.request.url).origin===self.location.origin){
    event.respondWith(fetch(event.request).catch(()=>caches.match('/offline.html')));
  }
});
