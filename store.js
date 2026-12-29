// 把照片和紀錄存在這台裝置的瀏覽器裡（IndexedDB），不會上傳到任何地方。
window.store=(()=>{
const ME='me',docs=new Map,urls=new Map,sizes=new Map,subs=[];
const req=r=>new Promise((ok,no)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
const fail=e=>{throw{code:e?.name==='QuotaExceededError'?'quota_exceeded':e?.code&&typeof e.code==='string'?e.code:'unavailable',message:String(e?.message||e)}};
let idb;
const bus='BroadcastChannel' in self?new BroadcastChannel('closet'):null;
const tx=(names,fn)=>new Promise((ok,no)=>{const t=idb.transaction(names,'readwrite');let out;t.oncomplete=()=>ok(out);t.onabort=t.onerror=()=>no(t.error||new Error('tx'));out=fn(t)});
async function open(){
  const o=indexedDB.open('closet',1);
  o.onupgradeneeded=()=>{o.result.createObjectStore('docs');o.result.createObjectStore('files')};
  idb=await req(o);idb.onversionchange=()=>idb.close();
  await load();navigator.storage?.persist?.().catch(()=>{});
  bus&&(bus.onmessage=()=>load().then(()=>fire()));
}
async function load(){
  const t=idb.transaction(['docs','files']),d=t.objectStore('docs'),f=t.objectStore('files');
  const[dk,dv,fk,fv]=await Promise.all([req(d.getAllKeys()),req(d.getAll()),req(f.getAllKeys()),req(f.getAll())]);
  docs.clear();dk.forEach((k,i)=>docs.set(k,dv[i]));
  fk.forEach((k,i)=>{if(!urls.has(k))setFile(k,fv[i])});
}
const setFile=(k,b)=>{urls.set(k,URL.createObjectURL(b));sizes.set(k,b.size)};
const ready=open().then(()=>true,()=>false);
const snap=c=>{const n=c.length+1,d=[...docs.keys()].filter(k=>k.startsWith(c+'/')&&!k.includes('/',n)).sort().map(k=>({id:k.slice(n),exists:true,data:()=>structuredClone(docs.get(k))}));return{docs:d,size:d.length,empty:!d.length,metadata:{fromCache:false}}};
const fire=p=>subs.forEach(s=>{if(!p||p.startsWith(s[0]+'/'))s[1](snap(s[0]))});
const chg=[],done=p=>{fire(p);bus?.postMessage(1);chg.forEach(f=>f())};
function doc(p){return{
  async set(v){v=structuredClone(v);await tx(['docs'],t=>{t.objectStore('docs').put(v,p)}).catch(fail);docs.set(p,v);done(p)},
  async update(v){
    let out=null,miss=false;
    await tx(['docs'],t=>{const s=t.objectStore('docs'),g=s.get(p);g.onsuccess=()=>{if(!g.result){miss=true;return}out={...g.result,...structuredClone(v)};s.put(out,p)}}).catch(fail);
    if(miss)throw{code:'invalid_argument'};docs.set(p,out);done(p)},
  async delete(){await tx(['docs'],t=>{t.objectStore('docs').delete(p)}).catch(fail);docs.delete(p);done(p)}}}
const db={collection:c=>({doc:i=>doc(c+'/'+i),onSnapshot(f){subs.push([c,f]);queueMicrotask(()=>f(snap(c)))}})};
const rid=()=>Array.from(crypto.getRandomValues(new Uint8Array(12)),b=>b.toString(16).padStart(2,'0')).join('');
const assets={
  url:i=>urls.get(i)||'missing',
  async upload(b){const id=rid();await tx(['files'],t=>{t.objectStore('files').put(b,id)}).catch(e=>fail(e?.name==='QuotaExceededError'?{code:'quota_or_state'}:e));setFile(id,b);return{id}},
  async delete(i){await tx(['files'],t=>{t.objectStore('files').delete(i)});if(urls.has(i)){URL.revokeObjectURL(urls.get(i));urls.delete(i);sizes.delete(i)}return{deleted:true}},
  async list(){const e=await navigator.storage?.estimate?.()||{},bytes=[...sizes.values()].reduce((a,b)=>a+b,0);return{assets:[],usage:{bytes,maxBytes:Math.max(bytes,(e.quota||0)-(e.usage||0)+bytes),files:sizes.size}}}};
function saveFile(b,name){const a=document.createElement('a'),u=URL.createObjectURL(b);a.href=u;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),60000)}
/* 備份檔：CLOSET1 + 目錄長度(4) + 目錄(JSON) + 所有照片接在後面 */
const MAGIC='CLOSET1\n';
async function dump(){
  const t=idb.transaction(['docs','files']),d=t.objectStore('docs'),f=t.objectStore('files');
  const[dk,dv,fk,fv]=await Promise.all([req(d.getAllKeys()),req(d.getAll()),req(f.getAllKeys()),req(f.getAll())]);
  const used=new Set(dv.flatMap(v=>[v.img,v.cut])),k=fk.map((x,i)=>[x,fv[i]]).filter(x=>used.has(x[0]));
  return{docs:dk.map((x,i)=>[x,dv[i]]),files:k}}
async function pack(){
  const{docs:ds,files:k}=await dump();
  const head=new TextEncoder().encode(JSON.stringify({v:1,at:Date.now(),docs:ds,files:k.map(([x,b])=>[x,b.size,b.type])}));
  const len=new Uint8Array(4);new DataView(len.buffer).setUint32(0,head.length);
  const n=new Date,p=x=>String(x).padStart(2,'0');
  return new File([MAGIC,len,head,...k.map(x=>x[1])],`我的衣櫃備份_${n.getFullYear()}${p(n.getMonth()+1)}${p(n.getDate())}.closet`,{type:'application/octet-stream'})}
const okPath=/^data\/users\/me\/lists\/(items|wears|outfits|settings|bodies)\/[\w-]{1,80}$/;
const valid=a=>a.filter(([k,v])=>okPath.test(k)&&v&&typeof v==='object');
async function apply(D,F){
  const files=[];for(const[k,b]of F)files.push([k,new Blob([await b.arrayBuffer()],{type:b.type})]);
  await tx(['docs','files'],t=>{for(const[k,b]of files)t.objectStore('files').put(b,k);for(const[k,v]of D)t.objectStore('docs').put(v,k)});
  await load();done()}
async function read(f){
  const h=new Uint8Array(await f.slice(0,12).arrayBuffer());
  if(new TextDecoder().decode(h.slice(0,8))!==MAGIC)throw new Error('format');
  const n=new DataView(h.buffer).getUint32(8),m=JSON.parse(await f.slice(12,12+n).text());
  if(m.v!==1||12+n+m.files.reduce((a,x)=>a+x[1],0)!==f.size)throw new Error('size');
  const D=valid(m.docs),F=[];let at=12+n;
  for(const[k,s,ty]of m.files){if(/^[\w-]{1,80}$/.test(k)&&/^image\/(jpeg|png|webp)$/.test(ty))F.push([k,f.slice(at,at+s,ty)]);at+=s}
  const cnt=x=>D.filter(d=>d[0].includes('/lists/'+x+'/')).length;
  return{items:cnt('items'),wears:cnt('wears'),apply:()=>apply(D,F)}}
return{pack,read,saveFile,dump,apply,valid,has:i=>urls.has(i),changed:f=>chg.push(f),async use(n){if(!await ready)return null;
  return{db,assets,user:{id:async()=>ME},downloads:{save:async r=>saveFile(new Blob([r.data],{type:'text/csv;charset=utf-8'}),r.filename)}}[n]??null}};
})();
