const SEED = []; // Personal shopping data is not committed to public Git.
const headers={"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","X-Robots-Tag":"noindex, nofollow"};
const json=(x,s=200)=>new Response(JSON.stringify(x),{status:s,headers:{...headers,"Content-Type":"application/json; charset=utf-8"}});
async function authorize(req,env){
 const email=(req.headers.get("oai-authenticated-user-email")||"").toLowerCase().trim();
 const identities=String(env.FAMILY_EMAILS||"").split(",").map(x=>x.toLowerCase().trim()).filter(Boolean);
 if(email&&identities.includes(email)&&req.headers.get("oai-authenticated-user-id"))return true;
 const key=(req.headers.get("X-Family-Key")||"");
 if(!env.BOARD_KEY_SHA256||!(/^[A-Za-z0-9_-]{43}$/.test(key)))return false;
 const dig=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(key))),n=>n.toString(16).padStart(2,"0")).join("");
 let diff=0; for(let i=0;i<64;i++)diff|=dig.charCodeAt(i)^String(env.BOARD_KEY_SHA256).charCodeAt(i);
 return String(env.BOARD_KEY_SHA256).length===64&&diff===0;
}
const allowed={kind:["shopping","menu","prep"],status:["need","ordered","bought"]};
function clean(obj){
 const out={};
 for(const k of ["kind","name","qty","store","price","note","link","status","person"]){
  if(!(k in obj))continue; const val=obj[k];
  if(k==="price"){if(val===null||val===""){out.price=null;continue}if(typeof val!=="number"||!Number.isFinite(val)||val<0||val>1000000)throw new Error("Некорректная цена");out.price=val;continue}
  if(typeof val!=="string"||val.length>(k==="note"?2000:k==="link"?600:200))throw new Error("Некорректное поле");
  if(allowed[k]&&!allowed[k].includes(val))throw new Error("Некорректный статус");
  if(k==="link"&&val&&!/^https:\/\//i.test(val))throw new Error("Нужна ссылка HTTPS");
  out[k]=val.trim();
 }return out;
}
async function ensureSeed(db){
 const m=await db.prepare("SELECT value FROM board_meta WHERE key='seeded'").first();
 if(m)return;
 const t=Date.now();
 let statements=SEED.map(row=>db.prepare("INSERT OR IGNORE INTO board_rows(id,data,updated_at) VALUES(?,?,?)").bind(row.id,JSON.stringify(row),t));
 statements.push(db.prepare("INSERT OR IGNORE INTO board_meta(key,value) VALUES('seeded','yes')"));
 await db.batch(statements);
}
export default {async fetch(req,env){
 const path=new URL(req.url).pathname;
 if(!path.startsWith("/api/")){
  if(req.method!=="GET")return json({error:"Not found"},404);
  return new Response(PAGE,{headers:{...headers,"Content-Type":"text/html; charset=utf-8","Content-Security-Policy":"default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'"}});
 }
 if(!await authorize(req,env))return json({error:"Доступ к списку закрыт"},401);
 try{
 const db=env.DB;if(!db)return json({error:"База пока недоступна"},503);
 await ensureSeed(db);
 if(path==="/api/state"&&req.method==="GET"){
  const a=await db.prepare("SELECT id,data,updated_at FROM board_rows WHERE deleted=0 ORDER BY CASE WHEN id GLOB 'r[0-9]*' THEN CAST(substr(id,2) AS INTEGER) ELSE 100000 END,updated_at,id").all();
  const b=await db.prepare("SELECT c.row_id,c.author,c.body,c.created_at FROM board_comments c JOIN board_rows r ON r.id=c.row_id WHERE r.deleted=0 ORDER BY c.created_at").all();
  return json({rows:a.results.map(r=>({...JSON.parse(r.data),id:r.id,updated_at:r.updated_at})),comments:b.results});
 }
 if(req.method!=="POST")return json({error:"Not found"},404);
 if(Number(req.headers.get("Content-Length"))>12000)return json({error:"Слишком много данных"},413);
 const raw=await req.text();if(raw.length>12000)return json({error:"Слишком много данных"},413);
 const x=JSON.parse(raw),t=Date.now();
 if(path==="/api/add"){
  const row={kind:"shopping",name:"",qty:"",store:"",price:null,note:"",link:"",status:"need",person:"",...clean(x)};
  if(!row.name)throw new Error("Введите название");
  row.id=crypto.randomUUID();
  await db.prepare("INSERT INTO board_rows(id,data,updated_at) VALUES(?,?,?)").bind(row.id,JSON.stringify(row),t).run();
 }else if(path==="/api/patch"){
  if(typeof x.id!=="string")throw new Error("Нет пункта");
  const patch=clean(x.patch||{});if("name" in patch&&!patch.name)throw new Error("Введите название");
  await db.prepare("UPDATE board_rows SET data=json_patch(data,?),updated_at=? WHERE id=? AND deleted=0").bind(JSON.stringify(patch),t,x.id).run();
  // json_patch removes null fields: UI normalizes those to empty.
 }else if(path==="/api/delete"){
  await db.prepare("UPDATE board_rows SET deleted=1,updated_at=? WHERE id=?").bind(t,String(x.id)).run();
 }else if(path==="/api/comment"){
  const author=String(x.author||"").trim().slice(0,40),body=String(x.body||"").trim();
  if(!author||!body||body.length>1000)throw new Error("Укажите имя и комментарий");
  if(!(await db.prepare("SELECT id FROM board_rows WHERE id=? AND deleted=0").bind(String(x.id)).first()))throw new Error("Пункт уже удалён");
  await db.prepare("INSERT INTO board_comments(id,row_id,author,body,created_at) VALUES(?,?,?,?,?)").bind(crypto.randomUUID(),String(x.id),author,body,t).run();
 }else return json({error:"Not found"},404);
 return json({ok:true});
 }catch(e){console.log("Board request error",e?.message);return json({error:"Не удалось сохранить. Проверьте данные и повторите."},400)}
}};
const PAGE=`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Новый год · общий план</title><style>
*{box-sizing:border-box}body{margin:0;background:#f6f4ef;color:#242b25;font:16px system-ui,sans-serif}main{max-width:760px;margin:auto;padding:18px 14px 104px}header{background:#163e31;color:white;padding:24px;border-radius:24px}h1{font-size:30px;margin:6px 0 8px}h2{font-size:20px;margin:16px 0 8px}p{margin:8px 0;line-height:1.45}small{font-size:14px;color:#566359}header small{color:#d6e6d9}.summary{display:flex;gap:8px;flex-wrap:wrap;margin:14px 0}.metric{flex:1;min-width:95px;padding:14px;background:white;border-radius:16px;border:1px solid #e1e6de}.metric strong{display:block;font-size:22px}.notice{border-left:4px solid #bd642d;background:#fff3e7;padding:13px;border-radius:10px;margin:12px 0}.nav{position:sticky;top:0;background:#f6f4ef;z-index:3;display:flex;gap:6px;overflow:auto;padding:10px 0}.nav button,button,select,input,textarea{font:inherit}button{border:0;cursor:pointer;border-radius:10px;padding:11px 13px;background:#e6ebe4;color:#1d372b;min-height:44px}button.active,button.primary{background:#245641;color:white}button.danger{background:#f8e0dd;color:#911a13}button:disabled{opacity:.5}input,select,textarea{border:1px solid #cbd5cc;background:white;border-radius:10px;padding:10px;min-height:44px;max-width:100%;width:100%;color:#242b25}textarea{resize:vertical}.row{background:white;border-radius:14px;border:1px solid #e1e6de;margin:9px 0;padding:12px;display:grid;grid-template-columns:32px 1fr auto;gap:9px;align-items:start}.row.done{opacity:.70}.row .check{width:27px;height:27px;accent-color:#245641;margin:6px 0}.row h3{font-size:17px;margin:2px 0 5px;line-height:1.25}.meta{font-size:14px;color:#566359}.note{font-size:14px;line-height:1.4;margin:6px 0;color:#39483b;overflow-wrap:anywhere}.cost{font-weight:700;white-space:nowrap;text-align:right}.actions{display:flex;gap:5px;flex-wrap:wrap;margin-top:8px}.actions button{font-size:14px;min-height:35px;padding:7px 10px}.actions a{color:#245641;padding:8px 0}.pill{display:inline-block;border-radius:999px;padding:3px 8px;background:#f0ead9;font-size:13px}.sync{font-size:14px;color:#d6e6d9}.toolbar{display:flex;align-items:center;gap:8px;margin:12px 0}.toolbar select{flex:1}.toolbar button{white-space:nowrap}.comment{background:#f2f5f0;border-radius:10px;padding:8px;margin:6px 0;overflow-wrap:anywhere;font-size:14px}.comment strong{display:block}dialog{border:none;max-width:min(95vw,540px);width:100%;border-radius:20px;padding:20px;max-height:88vh;overflow:auto}dialog::backdrop{background:#0008}label{display:block;margin:9px 0;font-size:14px;color:#425246}label input,label select,label textarea{margin-top:4px}.hidden{display:none!important}.foot{position:fixed;bottom:0;left:0;right:0;background:#fff;border-top:1px solid #e0e5db;padding:12px max(14px, env(safe-area-inset-right));display:flex;justify-content:center;gap:8px;z-index:4}.foot button{min-width:125px}.error{color:#a32020}.empty{background:white;border-radius:16px;padding:25px;text-align:center}.lock{max-width:440px;margin:12vh auto;background:white;padding:26px;border-radius:20px}.row a{overflow-wrap:anywhere}.muted{color:#67796d}.group{margin-top:20px}.group h2{font-size:17px;text-transform:uppercase;letter-spacing:.04em;color:#3a5a47}.two{display:grid;grid-template-columns:1fr 1fr;gap:8px}
@media(max-width:420px){main{padding:12px 9px 100px}header{padding:20px}h1{font-size:28px}.row{grid-template-columns:29px 1fr}.cost{grid-column:2;text-align:left}.nav button{padding:10px 11px;white-space:nowrap}.metric{padding:10px}}
</style></head><body><main><section id="locked" class="lock"><h1>🎄 Общий план</h1><p>Откройте ссылку с ключом доступа или введите ключ, чтобы увидеть семейный список.</p><input id="keyinput" placeholder="Ключ доступа" type="password" autocomplete="off"><p id="lockerror" class="error"></p><button class="primary" id="unlock">Обновить</button></section><div id="app" class="hidden"><header><small>31 декабря · на четверых</small><h1>🎄 Новый год 2027</h1><p>Меню, продукты и подготовка. Один список на двоих.</p><div class="sync" id="sync">Подключаемся…</div></header><div class="summary"><div class="metric"><small>Докупить</small><strong id="left">—</strong></div><div class="metric"><small>В пути</small><strong id="ordered">—</strong></div><div class="metric"><small>Известный остаток</small><strong id="sum">—</strong></div></div><div class="notice" id="notice"></div><nav class="nav" aria-label="Разделы"><button data-tab="need">Докупить</button><button data-tab="shopping">Все покупки</button><button data-tab="menu">Меню</button><button data-tab="prep">Подготовка</button></nav><div class="toolbar"><select id="storeFilter"><option value="">Все магазины</option></select><button class="primary" id="add">+ Добавить</button></div><div id="rows"></div><p class="muted" id="disclaimer">Цены ориентировочные, по каталогам 28 декабря; наличие и доставка по адресу не подтверждены. Дикси — ориентир по Москве, не цена филиала. Стоимость мяса, алкоголя и доставки не учтена.</p><div class="foot"><button id="share">Поделиться ссылкой</button><button class="primary" id="copy">Копировать список</button></div></div><dialog id="editor"><h2 id="editTitle">Пункт</h2><form id="editForm"><label>Название<input name="name" required maxlength="200"></label><div class="two"><label>Количество / дата<input name="qty" maxlength="200"></label><label>Ответственный<input name="person" maxlength="200" placeholder="Кто берёт?"></label></div><div id="shopFields"><label>Магазин<input name="store" maxlength="200"></label><label>Цена за нужное количество, ₽<input name="price" type="number" min="0" step=".01"></label><label>Ссылка на продукт<input name="link" type="url" maxlength="600"></label></div><label>Примечание<textarea name="note" rows="3" maxlength="2000"></textarea></label><p id="editError" class="error"></p><div class="actions"><button type="submit" class="primary">Сохранить</button><button type="button" id="cancel">Отмена</button><button type="button" class="danger" id="remove">Удалить</button></div></form><div id="comments"><h2>Комментарии</h2><div id="thread"></div><label>От кого<input id="author" maxlength="40" placeholder="Ваше имя"></label><label>Комментарий<textarea id="comment" maxlength="1000" rows="2"></textarea></label><button id="sendComment" class="primary">Добавить комментарий</button></div></dialog></main><script>
const $=s=>document.querySelector(s),money=x=>new Intl.NumberFormat('ru-RU',{maximumFractionDigits:0}).format(x)+' ₽';let key='',tab='need',state={rows:[],comments:[]},editing=null,busy=false;
try{key=new URLSearchParams(location.hash.slice(1)).get('k')||localStorage.getItem('ny-board-key')||''}catch{}
async function api(path,body){let r=await fetch('/api/'+path,{method:body?'POST':'GET',headers:{...(key?{'X-Family-Key':key}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(!r.ok){let j=await r.json().catch(()=>({}));throw Error(j.error||'Нет соединения')}return r.json()}
async function refresh(){if(busy)return;try{state=await api('state');$('#locked').classList.add('hidden');$('#app').classList.remove('hidden');$('#sync').textContent='Синхронизировано · '+new Date().toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'});try{localStorage.setItem('ny-board-key',key)}catch{};if(!$('#editor').open)render();else if(editing)renderComments()}catch(e){$('#sync').textContent='Не удалось обновить · попробуйте позже';if($('#app').classList.contains('hidden'))$('#lockerror').textContent=e.message}}
function el(t,c,txt){let x=document.createElement(t);if(c)x.className=c;if(txt!==undefined)x.textContent=txt;return x}
function btn(txt,fn,c){let x=el('button',c,txt);x.onclick=fn;return x}
async function mutate(path,data){if(busy)return;busy=true;try{await api(path,data)}catch(e){alert(e.message);throw e}finally{busy=false;await refresh()}}
function setTab(t){tab=t;$('#storeFilter').value='';render()}
function render(){
 let all=state.rows.filter(r=>r.kind==='shopping'),need=all.filter(r=>r.status==='need'),ordered=all.filter(r=>r.status==='ordered'),sum=need.reduce((a,r)=>a+(Number(r.price)||0),0);
 $('#left').textContent=need.length;$('#ordered').textContent=ordered.length;$('#sum').textContent=money(sum);
 let unknown=need.filter(r=>r.price==null).length;
 $('#notice').textContent=need.length?'Осталось купить '+need.length+' поз. '+(unknown?'Ещё '+unknown+' без цены (уточнить). ':'')+(ordered.length?'Не забыть получить '+ordered.length+' заказ.':''):'Всё куплено или заказано! '+(ordered.length?'Проверьте получение заказов.':'');
 document.querySelectorAll('[data-tab]').forEach(b=>b.classList.toggle('active',b.dataset.tab===tab));
 const filtered=tab==='need'?need:tab==='shopping'?all:state.rows.filter(r=>r.kind===tab);
 const sf=$('#storeFilter'),old=sf.value;sf.replaceChildren(new Option('Все магазины',''));[...new Set(filtered.map(r=>r.store).filter(Boolean))].sort().forEach(s=>sf.add(new Option(s,s)));sf.value=old;sf.style.display=['shopping','need'].includes(tab)?'':'none';
 const shown=filtered.filter(r=>!sf.value||r.store===sf.value),container=$('#rows');container.replaceChildren();
 if(!shown.length){container.append(el('div','empty','Ничего не осталось в этом разделе 🎉'));return}
 const groups=new Map();for(let r of shown){const g=r.kind==='shopping'?(r.status==='ordered'?'Заказано · получить':r.status==='bought'?'Уже есть':r.store||'Магазин не выбран'):r.kind==='prep'?(r.qty||'Подготовка'):'Блюда';if(!groups.has(g))groups.set(g,[]);groups.get(g).push(r)}
 for(let [g,rs] of groups){let section=el('section','group');section.append(el('h2','',g));for(let r of rs){let card=el('article','row'+(r.status==='bought'?' done':''));let ch=el('input','check');ch.type='checkbox';ch.checked=r.status==='bought';ch.setAttribute('aria-label','Готово: '+r.name);ch.onchange=()=>mutate('patch',{id:r.id,patch:{status:ch.checked?'bought':'need'}});let block=el('div');block.append(el('h3','',r.name),el('div','meta',[r.qty,r.person?'Ответственный: '+r.person:'',r.status==='ordered'?'Заказано':''].filter(Boolean).join(' · ')));
 if(r.note)block.append(el('p','note',r.note));let actions=el('div','actions');actions.append(btn('Изменить',()=>edit(r)),btn('💬 '+state.comments.filter(c=>c.row_id===r.id).length,()=>edit(r,true)));if(r.kind==='shopping'&&r.status==='need')actions.append(btn('Заказано',()=>mutate('patch',{id:r.id,patch:{status:'ordered'}})));if(r.kind==='shopping'&&r.status==='ordered')actions.append(btn('Отменить отметку',()=>mutate('patch',{id:r.id,patch:{status:'need'}})));if(r.link&&r.link.startsWith('https://')){let a=el('a','','В магазин');a.href=r.link;a.target='_blank';a.rel='noopener noreferrer';actions.append(a)}block.append(actions);card.append(ch,block,el('div','cost',r.kind==='shopping'&&r.status==='need'?(r.price==null?'Цена ?':money(r.price)):''));
 section.append(card)}container.append(section)}
}
function edit(row,comments=false){editing=row||null;const kind=row?.kind||(['need','shopping'].includes(tab)?'shopping':tab);$('#editTitle').textContent=row?'Изменить пункт':'Новый пункт';let f=$('#editForm');f.dataset.kind=kind;
 for(let n of ['name','qty','person','store','price','link','note'])f.elements[n].value=row?.[n]??'';$('#shopFields').classList.toggle('hidden',kind!=='shopping');$('#comments').classList.toggle('hidden',!row);$('#remove').classList.toggle('hidden',!row);$('#editError').textContent='';$('#comment').value='';try{$('#author').value=localStorage.getItem('ny-name')||''}catch{};$('#editor').showModal();renderComments();if(comments)$('#author').focus()}
function renderComments(){let e=$('#thread');e.replaceChildren();if(!editing)return;for(let c of state.comments.filter(c=>c.row_id===editing.id)){let x=el('div','comment');x.append(el('strong','',c.author+' · '+new Date(c.created_at).toLocaleString('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})),el('span','',c.body));e.append(x)}}
$('#editForm').onsubmit=async e=>{e.preventDefault();let f=e.target,patch={};for(let n of ['name','qty','person','store','price','link','note']){let value=f.elements[n].value.trim();if(n==='price')value=value===''?null:Number(value);if(!editing||value!==(editing[n]??(n==='price'?null:'')))patch[n]=value}try{if(editing)await mutate('patch',{id:editing.id,patch});else await mutate('add',{...patch,kind:f.dataset.kind});$('#editor').close();editing=null;render()}catch(err){$('#editError').textContent=err.message}};
$('#cancel').onclick=()=>{$('#editor').close();editing=null;render()};$('#remove').onclick=async()=>{if(editing&&confirm('Удалить этот пункт из общего списка?')){await mutate('delete',{id:editing.id});$('#editor').close();editing=null;render()}};
$('#sendComment').onclick=async()=>{let author=$('#author').value.trim(),body=$('#comment').value.trim();if(!author||!body){alert('Нужно имя и комментарий');return}try{localStorage.setItem('ny-name',author)}catch{};await mutate('comment',{id:editing.id,author,body});$('#comment').value='';renderComments()};
$('#unlock').onclick=()=>{key=$('#keyinput').value.trim();refresh()};$('#add').onclick=()=>edit(null);$('#storeFilter').onchange=render;document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>setTab(b.dataset.tab));
async function copyText(t){try{await navigator.clipboard.writeText(t);alert('Скопировано')}catch{prompt('Скопируйте:',t)}}
$('#share').onclick=()=>copyText(location.origin+'/#k='+encodeURIComponent(key));
$('#copy').onclick=()=>copyText('Купить к Новому году:\\n'+state.rows.filter(r=>r.kind==='shopping'&&r.status==='need').map(r=>'☐ '+r.name+' — '+r.qty+' ('+(r.store||'уточнить')+')').join('\\n'));
refresh();setInterval(refresh,5000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()});
</script></body></html>`;

