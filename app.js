// Application partagée : Supabase Auth + PostgreSQL + Realtime + Storage.
const SUPABASE_URL = "https://bxwbampgtkcymfbrytxw.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_Lp1_i1GRpal5Tlz7Nx97lg_Dkx_KQud";
const supabaseClient = window.supabase.createClient(
    SUPABASE_URL,
    SUPABASE_PUBLISHABLE_KEY
);

console.log("Connexion Supabase initialisée");
const TRASH_MS = 48 *  60 * 60 * 1000;
const $ = id => document.getElementById(id);
const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
let cakes=[], orders=[], channel=null, user=null, photoFile=null, busy=false;
const today=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`};
const uid=()=>crypto.randomUUID();
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const dateFR=v=>v?new Date(v+"T12:00:00").toLocaleDateString("fr-FR"):"—";
const payTag=v=>v==="Réglé"?'<span class="tag green">Réglé</span>':'<span class="tag red">Non réglé</span>';
function err(e){console.error(e);alert(e?.message||"Une erreur est survenue.");}
function showLogin(on){$("loginScreen").classList.toggle("hidden",!on);$("logoutButton").classList.toggle("hidden",on);}
function nav(page){document.querySelectorAll(".page").forEach(x=>x.classList.toggle("hidden",x.id!==page));document.querySelectorAll(".nav").forEach(x=>x.classList.toggle("active",x.dataset.page===page));}
document.querySelectorAll(".nav").forEach(x=>x.addEventListener("click",()=>nav(x.dataset.page)));
document.querySelectorAll("[data-go]").forEach(x=>x.addEventListener("click",()=>nav(x.dataset.go)));

async function load(){
 if(busy)return; busy=true;
 try{
  const [a,b]=await Promise.all([db.from("cakes").select("*").order("name"),db.from("orders").select("*").order("pickup_date",{ascending:false})]);
  if(a.error)throw a.error;if(b.error)throw b.error;
  cakes=(a.data||[]);orders=(b.data||[]);await purge();orders=orders.filter(o=>!o.deleted_at||Date.now()-new Date(o.deleted_at).getTime()<TRASH_MS);render();
 }catch(e){err(e);}finally{busy=false;}
}
async function purge(){
 const cutoff=new Date(Date.now()-TRASH_MS).toISOString();
 const {error}=await db.from("orders").delete().not("deleted_at","is",null).lt("deleted_at",cutoff);
 if(error)console.warn(error.message);
}
function subscribe(){
 if(channel)db.removeChannel(channel);
 channel=db.channel("shared-tartines")
 .on("postgres_changes",{event:"*",schema:"public",table:"cakes"},load)
 .on("postgres_changes",{event:"*",schema:"public",table:"orders"},load).subscribe();
}
function render(){
 const active=orders.filter(o=>!o.deleted_at);
 $("todayCount").textContent=active.filter(o=>o.pickup_date===today()&&o.status!=="Remise au client").length;
 $("pendingCount").textContent=active.filter(o=>["À préparer","En préparation"].includes(o.status)).length;
 $("unpaidCount").textContent=active.filter(o=>o.paid==="Non réglé").length;
 $("availableCount").textContent=cakes.filter(c=>c.available).length;
 const upcoming=active.filter(o=>o.pickup_date>=today()&&o.status!=="Remise au client").sort((a,b)=>a.pickup_date.localeCompare(b.pickup_date)).slice(0,8);
 $("upcomingTable").innerHTML=upcoming.length?upcoming.map(o=>`<tr><td>${dateFR(o.pickup_date)}</td><td>${esc(o.cake)}</td><td>${esc(o.customer)}</td><td>${esc(o.size||"—")}</td><td>${payTag(o.paid)}</td><td>${esc(o.status)}</td></tr>`).join(""):'<tr><td colspan="6" class="empty">Aucune commande à venir.</td></tr>';
 const search=$("searchOrder").value.toLowerCase().trim(),month=$("filterMonth").value;
 const filtered=active.filter(o=>(!search||[o.cake,o.customer,o.phone,o.seller].join(" ").toLowerCase().includes(search))&&(!month||o.pickup_date.startsWith(month)));
 $("ordersTable").innerHTML=filtered.length?filtered.map(o=>`<tr><td>${dateFR(o.pickup_date)}</td><td><b>${esc(o.cake)}</b></td><td>${esc(o.size||"—")}</td><td>${esc(o.customer)}</td><td>${esc(o.phone||"—")}</td><td>${esc(o.seller||"—")}</td><td>${payTag(o.paid)}</td><td><select onchange="changeStatus('${o.id}',this.value)">${["À préparer","En préparation","Prête","Remise au client"].map(s=>`<option ${o.status===s?"selected":""}>${s}</option>`).join("")}</select></td><td><button class="action" onclick="editOrder('${o.id}')">Modifier</button> <button class="action recovered-action" onclick="markRecovered('${o.id}')">✓ Récupérée</button> <button class="action" onclick="deleteOrder('${o.id}')">Supprimer</button></td></tr>`).join(""):'<tr><td colspan="9" class="empty">Aucune commande trouvée.</td></tr>';
 $("availabilityGrid").innerHTML=cakes.length?cakes.map(c=>`<article class="cake-card">${c.photo_url?`<img class="cake-photo" src="${esc(c.photo_url)}" alt="${esc(c.name)}">`:""}<h3>${esc(c.name)}</h3><span class="tag ${c.available?"green":"red"}">${c.available?"Disponible":"Non disponible"}</span><p>${c.available?"Ce gâteau peut être proposé.":esc(c.reason||"Motif non renseigné")}</p><select onchange="changeAvailability('${c.id}',this.value)"><option value="true" ${c.available?"selected":""}>Disponible</option><option value="false" ${!c.available?"selected":""}>Non disponible</option></select><button class="action" onclick="editCake('${c.id}')">Modifier</button></article>`).join(""):'<div class="empty">Aucun gâteau dans le catalogue.</div>';
 $("cakeList").innerHTML=cakes.length?cakes.map(c=>`<div class="cake-row"><div class="cake-row-main">${c.photo_url?`<img class="cake-thumb" src="${esc(c.photo_url)}" alt="">`:""}<div><b>${esc(c.name)}</b><br><small class="muted">${c.available?"Disponible":"Non disponible · "+esc(c.reason||"Motif non renseigné")}</small></div></div><div><button class="action" onclick="editCake('${c.id}')">Modifier</button> <button class="action" onclick="deleteCake('${c.id}')">Supprimer</button></div></div>`).join(""):'<div class="empty">Ajoutez vos premiers gâteaux.</div>';
 const trashed=orders.filter(o=>o.deleted_at);
 $("trashList").innerHTML=trashed.length?trashed.map(o=>{const left=Math.max(0,TRASH_MS-(Date.now()-new Date(o.deleted_at).getTime()));return `<div class="trash-item"><div class="trash-info"><b>${esc(o.cake)} — ${esc(o.customer)}</b><small class="muted">${dateFR(o.pickup_date)} · ${esc(o.deletion_reason||"Commande supprimée")}</small><span class="remaining-time">Suppression définitive dans ${Math.floor(left/3600000)} h ${Math.floor(left%3600000/60000)} min</span></div><div class="trash-actions"><button class="btn secondary" onclick="restoreOrder('${o.id}')">Restaurer</button><button class="btn danger" onclick="permanentDelete('${o.id}')">Supprimer définitivement</button></div></div>`}).join(""):'<div class="empty">La corbeille est vide.</div>';
 const sel=$("orderCake"),val=sel.value;sel.innerHTML='<option value="">Choisir un gâteau</option>'+cakes.map(c=>`<option value="${esc(c.name)}" ${!c.available?"disabled":""}>${esc(c.name)}${c.available?"":" (indisponible)"}</option>`).join("");if([...sel.options].some(x=>x.value===val&&!x.disabled))sel.value=val;
}
$("searchOrder").addEventListener("input",render);$("filterMonth").addEventListener("change",render);
function resetOrder(){ $("orderForm").reset();$("orderId").value="";$("orderDate").value=today();$("orderFormTitle").textContent="Nouvelle commande";$("orderForm").classList.add("hidden");}
$("newOrder").addEventListener("click",()=>{resetOrder();$("orderForm").classList.remove("hidden");$("orderForm").scrollIntoView({behavior:"smooth"});});
$("cancelOrder").addEventListener("click",resetOrder);
$("orderForm").addEventListener("submit",async e=>{
 e.preventDefault();const id=$("orderId").value;
 const row={pickup_date:$("orderDate").value,cake:$("orderCake").value,size:$("orderSize").value.trim(),customer:$("customer").value.trim(),phone:$("phone").value.trim(),seller:$("seller").value.trim(),paid:$("paid").value,status:$("status").value,note:$("note").value.trim(),deleted_at:null,deletion_reason:null};
 try{const q=id?db.from("orders").update(row).eq("id",id):db.from("orders").insert(row);const {error}=await q;if(error)throw error;resetOrder();await load();alert("Commande enregistrée et synchronisée.");}catch(x){err(x);}
});
window.editOrder=id=>{const o=orders.find(x=>x.id===id&&!x.deleted_at);if(!o)return;$("orderId").value=o.id;$("orderFormTitle").textContent="Modifier la commande";$("orderDate").value=o.pickup_date;$("orderCake").value=o.cake;$("orderSize").value=o.size||"";$("customer").value=o.customer;$("phone").value=o.phone||"";$("seller").value=o.seller||"";$("paid").value=o.paid;$("status").value=o.status;$("note").value=o.note||"";$("orderForm").classList.remove("hidden");$("orderForm").scrollIntoView({behavior:"smooth"});};
async function trash(id,reason){const {error}=await db.from("orders").update({deleted_at:new Date().toISOString(),deletion_reason:reason}).eq("id",id);if(error)throw error;await load();}
window.deleteOrder=async id=>{if(confirm("Mettre cette commande dans la corbeille ? Suppression définitive après 48 h."))try{await trash(id,"Supprimée manuellement")}catch(e){err(e)}};
window.markRecovered=async id=>{if(confirm("Confirmer que le client a récupéré cette commande ?"))try{await trash(id,"Commande récupérée par le client")}catch(e){err(e)}};
window.restoreOrder=async id=>{const {error}=await db.from("orders").update({deleted_at:null,deletion_reason:null}).eq("id",id);if(error)err(error);else load();};
window.permanentDelete=async id=>{if(!confirm("Suppression définitive et irréversible ?"))return;const {error}=await db.from("orders").delete().eq("id",id);if(error)err(error);else load();};
window.changeStatus=async(id,status)=>{const {error}=await db.from("orders").update({status}).eq("id",id);if(error)err(error);};
window.changeAvailability=async(id,v)=>{const c=cakes.find(x=>x.id===id);let reason=c.reason||"";if(v==="false"&&!reason)reason=prompt("Motif de l'indisponibilité ?")||"Motif non renseigné";if(v==="true")reason="";const {error}=await db.from("cakes").update({available:v==="true",reason}).eq("id",id);if(error)err(error);};
function resetCake(){ $("cakeForm").reset();$("cakeId").value="";$("cakeFormTitle").textContent="Ajouter un gâteau";$("cakePreview").src="";$("cakePreview").classList.add("hidden");photoFile=null;$("cakeForm").classList.add("hidden");}
$("newCake").addEventListener("click",()=>{resetCake();$("cakeForm").classList.remove("hidden")});$("cancelCake").addEventListener("click",resetCake);
$("cakePhoto").addEventListener("change",()=>{photoFile=$("cakePhoto").files[0]||null;if(photoFile){$("cakePreview").src=URL.createObjectURL(photoFile);$("cakePreview").classList.remove("hidden")}});
async function uploadPhoto(file,id){const ext=(file.name.split(".").pop()||"jpg").replace(/[^a-z0-9]/gi,"");const path=`${id}/${Date.now()}.${ext}`;const {error}=await db.storage.from("cake-photos").upload(path,file,{contentType:file.type,upsert:true});if(error)throw error;return db.storage.from("cake-photos").getPublicUrl(path).data.publicUrl;}
$("cakeForm").addEventListener("submit",async e=>{e.preventDefault();const id=$("cakeId").value||uid(),old=cakes.find(x=>x.id===id),available=$("cakeAvailable").value==="true";const row={id,name:$("cakeName").value.trim(),available,reason:available?"":$("cakeReason").value.trim()||"Motif non renseigné",photo_url:old?.photo_url||null};try{if(photoFile)row.photo_url=await uploadPhoto(photoFile,id);const {error}=await db.from("cakes").upsert(row);if(error)throw error;resetCake();await load();alert("Gâteau enregistré et synchronisé.");}catch(x){err(x)}});
window.editCake=id=>{const c=cakes.find(x=>x.id===id);if(!c)return;$("cakeId").value=c.id;$("cakeName").value=c.name;$("cakeAvailable").value=String(c.available);$("cakeReason").value=c.reason||"";$("cakeFormTitle").textContent="Modifier le gâteau";if(c.photo_url){$("cakePreview").src=c.photo_url;$("cakePreview").classList.remove("hidden")}$("cakeForm").classList.remove("hidden");$("cakeForm").scrollIntoView({behavior:"smooth"});};
window.deleteCake=async id=>{const c=cakes.find(x=>x.id===id);if(!c||!confirm(`Supprimer ${c.name} du catalogue ?`))return;const {error}=await db.from("cakes").delete().eq("id",id);if(error)err(error);};
$("exportCsv").addEventListener("click",()=>{const heads=["Date de retrait","Gâteau","Nombre de personnes","Client","Téléphone","Vendeur","Paiement","État","Remarque"];const rows=orders.filter(o=>!o.deleted_at).map(o=>[o.pickup_date,o.cake,o.size,o.customer,o.phone,o.seller,o.paid,o.status,o.note]);const csv=[heads,...rows].map(r=>r.map(v=>`"${String(v??"").replace(/"/g,'""')}"`).join(";")).join("\r\n");const url=URL.createObjectURL(new Blob(["\ufeff"+csv],{type:"text/csv;charset=utf-8"}));const a=document.createElement("a");a.href=url;a.download=`commandes-${today()}.csv`;a.click();URL.revokeObjectURL(url);});
$("loginForm").addEventListener("submit",async e=>{e.preventDefault();$("loginError").textContent="";const {data,error}=await db.auth.signInWithPassword({email:$("loginEmail").value.trim(),password:$("loginPassword").value});
if(error){
  console.error("Erreur Supabase :", error);
  $("loginError").textContent = "Erreur : " + error.message;
  return;
}
    user=data.user;showLogin(false);await load();subscribe();});
$("logoutButton").addEventListener("click",async()=>{if(channel)await db.removeChannel(channel);await db.auth.signOut();user=null;showLogin(true);});
async function init(){
 $("today").textContent=new Date().toLocaleDateString("fr-FR",{weekday:"long",day:"numeric",month:"long",year:"numeric"});$("orderDate").value=today();
 if(SUPABASE_URL.includes("COLLER_ICI")||SUPABASE_ANON_KEY.includes("COLLER_ICI")){$("loginError").textContent="Configurez d'abord l'URL et la clé Supabase dans app.js.";return;}
 const {data:{session}}=await db.auth.getSession();if(session){user=session.user;showLogin(false);await load();subscribe()}else showLogin(true);
 setInterval(()=>{if(user)purge()},60*60*1000);
}
init();
