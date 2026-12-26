import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
const files = readdirSync("dist", { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile() && f.name !== "sw.js")
  .map((f) => (f.parentPath + "/" + f.name).replaceAll("\\", "/").slice(5));
const hash = createHash("sha256");
for (const file of files) hash.update(readFileSync("dist/" + file));
writeFileSync(
  "dist/sw.js",
  `
const prefix='sous-speed:'+self.registration.scope+':'
const name=prefix+'${hash.digest("hex").slice(0, 16)}'
// Switch the cached shell for future navigations without reloading open sessions.
self.addEventListener('install',e=>e.waitUntil((async()=>{
 const cache=await caches.open(name)
 await cache.addAll(${JSON.stringify(files)}.map(path=>new Request(path,{cache:'reload'})))
 await self.skipWaiting()
})()))
self.addEventListener('message',e=>{
 if(e.data==='version') e.source.postMessage({build:${JSON.stringify(process.env.VITE_BUILD_NUMBER || "")}})
})
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith(prefix)&&k!==name).map(k=>caches.delete(k))))))
self.addEventListener('fetch',e=>{
 if(e.request.method!=='GET')return
 e.respondWith(caches.open(name).then(async c=>await c.match(e.request.mode==='navigate'?'index.html':e.request,{ignoreVary:true})||fetch(e.request)))
})
`,
);
