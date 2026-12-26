import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, relative, sep } from "node:path";
const files = readdirSync("dist", { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile() && f.name !== "sw.js")
  .map((f) => relative("dist", join(f.parentPath, f.name)).split(sep).join("/"))
  .sort();
const hash = createHash("sha256");
for (const file of files)
  hash.update(file).update(readFileSync("dist/" + file));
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
// Keep one previous build for lazy imports and workers in open tabs.
const older = async () => (await caches.keys()).filter(k=>k.startsWith(prefix)&&k!==name)
self.addEventListener('activate',e=>e.waitUntil(older().then(keys=>Promise.all(keys.slice(0,-1).map(k=>caches.delete(k))))))
self.addEventListener('fetch',e=>{
 const req=e.request
 if(req.method!=='GET'||!req.url.startsWith(self.registration.scope))return
 e.respondWith((async()=>{
   try {
     const cache=await caches.open(name)
     const hit=await cache.match(req.mode==='navigate'?'index.html':req,{ignoreVary:true})
     if(hit)return hit
     if(req.url.startsWith(self.registration.scope+'assets/')){
       const previous=(await older()).at(-1)
       if(previous){
         const asset=await caches.match(req,{cacheName:previous,ignoreVary:true})
         if(asset)return asset
       }
     }
   } catch { /* Cache storage may be blocked or evicted. */ }
   return fetch(req)
 })())
})
`,
);
