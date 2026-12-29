// 雲端自動備份：存到使用者自己的 GitHub 私人空間。通行碼只留在這台裝置，不進程式、不進備份檔。
window.cloud=(()=>{
const KEY='closet-cloud',API='https://api.github.com/repos/',PACK=6e6,subs=[];
let cfg=null,run=null,state='',timer=0,busyFn=()=>false;
try{cfg=JSON.parse(localStorage.getItem(KEY))}catch{}
const keep=p=>{if(!cfg)return;cfg={...cfg,...p};try{localStorage.setItem(KEY,JSON.stringify(cfg))}catch{}};
const tell=()=>subs.forEach(f=>f());
const bad=(code,msg)=>Object.assign(new Error(msg||code),{code});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function api(path,{method='GET',body,raw,ok404}={},c=cfg,n=0){
  let r;
  try{r=await fetch(API+c.repo+path,{method,cache:'no-store',headers:{Accept:raw?'application/vnd.github.raw+json':'application/vnd.github+json',Authorization:'Bearer '+c.key,'X-GitHub-Api-Version':'2022-11-28',...(body?{'Content-Type':'application/json'}:{})},body:body&&JSON.stringify(body),signal:AbortSignal.timeout?.(120000)})}
  catch{throw bad('offline')}
  if(r.ok)return raw?r.blob():r.json();
  if(ok404&&(r.status===404||r.status===409))return null;
  const left=r.headers.get('x-ratelimit-remaining'),ra=+r.headers.get('retry-after');
  if(r.status===429||(r.status===403&&(ra||left==='0'))){if(n<2&&ra&&ra<=60){await wait(ra*1000);return api(path,{method,body,raw,ok404},c,n+1)}throw bad('limit')}
  if(r.status>=500){if(n<2){await wait(1500*(n+1));return api(path,{method,body,raw,ok404},c,n+1)}throw bad('offline')}
  throw bad({401:'key',403:'perm',404:'repo',409:'race',422:'race'}[r.status]||'other',String(r.status))}
const b64=b=>new Promise((ok,no)=>{const f=new FileReader;f.onload=()=>ok(f.result.slice(f.result.indexOf(',')+1));f.onerror=()=>no(f.error);f.readAsDataURL(b)});
const blob=async b=>(await api('/git/blobs',{method:'POST',body:{encoding:'base64',content:await b64(b)}})).sha;
/* 每次都確認空間還是私人的，公開的一律不傳 */
async function check(c=cfg){const r=await api('',{},c);if(r.private!==true)throw bad('public');if(r.permissions&&!r.permissions.push)throw bad('perm');return r}
async function head(branch,c=cfg){
  const ref=await api('/git/ref/heads/'+branch,{ok404:true},c);if(!ref)return null;
  const commit=ref.object.sha,tree=(await api('/git/commits/'+commit,{},c)).tree.sha,t=(await api('/git/trees/'+tree,{},c)).tree;
  return{commit,tree,data:t.find(x=>x.path==='data.json')?.sha||''}}
async function manifest(sha,c=cfg){const m=JSON.parse(await(await api('/git/blobs/'+sha,{raw:true},c)).text());if(m.v!==1||!Array.isArray(m.docs)||!Array.isArray(m.files))throw bad('format');return m}
async function commit(branch,h,tree,msg){
  const t=await api('/git/trees',{method:'POST',body:{base_tree:h.tree,tree}}),c=await api('/git/commits',{method:'POST',body:{message:msg,tree:t.sha,parents:[h.commit]}});
  await api('/git/refs/heads/'+branch,{method:'PATCH',body:{sha:c.sha,force:false}});return{commit:c.sha,tree:t.sha}}
const mode=(path,sha)=>({path,mode:'100644',type:'blob',sha});
const hash=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),x=>x.toString(16).padStart(2,'0')).join('');
const sigOf=docs=>hash(JSON.stringify([...docs].sort((a,b)=>a[0]<b[0]?-1:1)));
async function push(force){
  const d=await store.dump(),sig=await sigOf(d.docs);
  if(!force&&sig===cfg.sig&&!cfg.part)return false;
  if(!d.docs.some(x=>x[0].includes('/lists/items/')))throw bad('empty');
  const branch=(await check()).default_branch;
  let h=await head(branch);
  if(!h){await api('/contents/README.md',{method:'PUT',body:{message:'開始備份',content:btoa('closet backup')}});
    for(let i=0;i<5&&!(h=await head(branch));i++)await wait(1000);if(!h)throw bad('other')}
  // 雲端的內容不是這台寫的：先問，不蓋掉
  if(h.data&&h.data!==cfg.last&&force!=='over'){await wait(cfg.last?2500:0);h=await head(branch);if(h.data!==cfg.last)throw bad('conflict')}
  let files=[];if(h.data)files=(await manifest(h.data)).files;
  const have=new Set(files.map(f=>f[0])),miss=d.files.filter(f=>!have.has(f[0])),groups=[];
  for(const f of miss){const g=groups.at(-1);if(g&&g.size+f[1].size<=PACK){g.list.push(f);g.size+=f[1].size}else groups.push({list:[f],size:f[1].size})}
  if(!groups.length)groups.push(null);
  let k=0;
  for(const g of groups){
    const tree=[];
    if(g){state=`正在上傳照片，${k} / ${miss.length} 張`;tell();
      const name=`packs/${Date.now().toString(36)}${Math.random().toString(36).slice(2,8)}.bin`;let at=0;
      tree.push(mode(name,await blob(new Blob(g.list.map(f=>f[1])))));
      files=[...files,...g.list.map(([id,b])=>{const r=[id,b.type,b.size,name,at];at+=b.size;return r})];k+=g.list.length}
    const last=g===groups.at(-1),data=await blob(new Blob([JSON.stringify({v:1,at:Date.now(),part:!last,docs:d.docs,files})]));
    tree.push(mode('data.json',data));
    const n=await commit(branch,h,tree,'衣櫃備份');h={...n,data};
    keep({last:data,part:!last,...(last?{sig,at:Date.now(),n:d.docs.filter(x=>x[0].includes('/lists/items/')).length}:{})})}
  return true}
const once=fn=>navigator.locks?navigator.locks.request(KEY,{ifAvailable:true},l=>l?fn():null):fn();
function work(fn){return run??=(async()=>{
  tell();
  try{const r=await once(fn);keep({err:''});return{ok:true,did:r}}
  catch(e){const code=e?.code&&typeof e.code==='string'?e.code:'other';if(code==='empty')return{ok:false,code};if(code==='other')console.warn(e);if(cfg)keep({err:code});if(['offline','limit','race','other'].includes(code))soon(3e5);return{ok:false,code}}
  finally{run=null;state='';queueMicrotask(tell)}})()}
const ready=()=>cfg?.key&&navigator.onLine&&!busyFn()&&!['key','perm','repo','public','conflict','format'].includes(cfg.err);
/* 改完東西 40 秒後自動傳；離開頁面時馬上傳 */
function soon(ms=40000){clearTimeout(timer);if(cfg)timer=setTimeout(()=>run?soon(15000):ready()?work(()=>push()):cfg&&busyFn()&&soon(15000),ms)}
async function pull(c=cfg){
  const h=await head((await check(c)).default_branch,c);if(!h?.data)throw bad('none');
  const m=await manifest(h.data,c),D=store.valid(m.docs),used=new Set(D.flatMap(([,v])=>[v.img,v.cut])),need=m.files.filter(f=>used.has(f[0])&&!store.has(f[0])),packs=[...new Set(need.map(f=>f[3]))],F=[];
  const t=packs.length?(await api('/git/trees/'+h.tree+'?recursive=1',{},c)).tree:[];let n=0;
  for(const p of packs){state=`正在下載照片，${n} / ${need.length} 張`;tell();
    const s=t.find(x=>x.path===p)?.sha;if(!s)continue;const b=await api('/git/blobs/'+s,{raw:true},c);
    for(const[id,ty,size,pk,at]of need)if(pk===p&&/^[\w-]{1,80}$/.test(id)&&/^image\/(jpeg|png|webp)$/.test(ty)&&at+size<=b.size){F.push([id,b.slice(at,at+size,ty)]);n++}}
  await store.apply(D,F);keep({last:h.data,sig:'',err:''});return{items:D.filter(x=>x[0].includes('/lists/items/')).length,lost:need.length-F.length}}
return{
  get on(){return!!cfg?.key},get info(){return cfg?{repo:cfg.repo,at:cfg.at,n:cfg.n,err:cfg.err||''}:null},get state(){return run?state||'正在備份…':''},
  watch(f){subs.push(f)},busy(f){busyFn=f},
  /* 連線前先試一次，回報雲端裡有沒有東西 */
  async connect(repo,key){const c={...(cfg?.repo===repo?cfg:{}),repo,key};
    try{const h=await head((await check(c)).default_branch,c);let r={ok:true,has:0};
      const other=h?.data&&h.data!==c.last;
      if(other){const m=await manifest(h.data,c);r.has=m.docs.filter(x=>x[0].includes('/lists/items/')).length;r.at=m.at}
      cfg=c;keep({err:other?'conflict':''});tell();return r}
    catch(e){return{ok:false,code:e?.code||'other'}}},
  now:o=>work(()=>push(o||true)),restore:()=>work(()=>pull()),
  off(){clearTimeout(timer);cfg=null;try{localStorage.removeItem(KEY)}catch{}tell()},
  start(){store.changed(()=>cfg&&soon());if(cfg)soon(4000);
    addEventListener('online',()=>cfg&&soon(3000));
    document.addEventListener('visibilitychange',()=>{if(!cfg)return;if(document.hidden){if(ready())work(()=>push())}else soon(4000)})}}
})();
