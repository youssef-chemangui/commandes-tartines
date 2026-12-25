// Application partagée : Supabase PostgreSQL + Realtime + Storage (sans authentification).
// Clé publique (anon / publishable) uniquement. Ne jamais mettre de clé service_role ici.
const SUPABASE_URL = "https://bxwbampgtkcymfbrytxw.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_Lp1_i1GRpal5Tlz7Nx97lg_Dkx_KQud";

const db = window.supabase.createClient(
  SUPABASE_URL,
  SUPABASE_ANON_KEY
);

const TRASH_MS = 48 * 60 * 60 * 1000; // conservation en corbeille : 48 h
const POLL_MS = 30 * 1000;            // filet de sécurité si Realtime est coupé
const $ = id => document.getElementById(id);
const EMAIL_DOMAIN = "tartines.local"; // le pseudo est converti en e-mail interne (jamais utilisé pour envoyer des mails)
const sellerName = () => profile ? `${profile.prenom} ${profile.nom}` : "";
const pseudoToEmail = p => String(p).trim().replace(/\s+/g, "").toLowerCase() + "@" + EMAIL_DOMAIN;

let cakes = [], orders = [];
let user = null, profile = null;
let clients = [], editingOrder = null;
let channel = null, photoFile = null;
let loading = false, pendingLoad = false;
let loadTimer = null, resubTimer = null;

/* ---------- Utilitaires ---------- */
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const uid = () => crypto.randomUUID();
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const dateFR = v => v ? new Date(v + "T12:00:00").toLocaleDateString("fr-FR") : "—";
const payTag = v => v === "Réglé" ? '<span class="tag green">Réglé</span>' : '<span class="tag red">Non réglé</span>';
const fmtSize = v => v ? (/^\d+$/.test(String(v).trim()) ? `${String(v).trim()} pers.` : esc(v)) : "—";
const cakeLabel = o => `<span class="cake-name">${esc(o.cake)}${(o.quantity || 1) > 1 ? ` <span class="qty">× ${o.quantity}</span>` : ""}</span>`;
const fmtPhone = v => {
  const t = String(v ?? "").trim();
  if (!t) return "—";
  const shown = /^0\d{9}$/.test(t) ? t.replace(/(\d{2})(?=\d)/g, "$1 ") : t;
  const raw = t.replace(/[^0-9+]/g, "");
  return raw.length >= 6 ? `<a class="tel" href="tel:${esc(raw)}">${esc(shown)}</a>` : esc(shown);
};
// Étiquette de chaque cellule (utilisée par l'affichage « cartes » sur téléphone)
function labelCells(tbody) {
  if (!tbody) return;
  const heads = [...tbody.closest("table").querySelectorAll("thead th")].map(h => h.textContent.trim());
  tbody.querySelectorAll("tr").forEach(tr => {
    if (tr.children.length === heads.length) [...tr.children].forEach((td, i) => td.setAttribute("data-label", heads[i]));
  });
}

function err(e) {
  console.error(e);
  alert(e?.message || "Une erreur est survenue.");
}

/* Bandeau discret d'état réseau / synchronisation */
function setStatus(msg) {
  let el = $("syncStatus");
  if (!el) {
    el = document.createElement("div");
    el.id = "syncStatus";
    el.style.cssText = "position:fixed;left:50%;bottom:12px;transform:translateX(-50%);background:#8a1f1f;color:#fff;padding:8px 14px;border-radius:999px;font:600 13px system-ui,sans-serif;z-index:9999;display:none;box-shadow:0 2px 8px rgba(0,0,0,.3)";
    document.body.appendChild(el);
  }
  el.textContent = msg || "";
  el.style.display = msg ? "block" : "none";
}

function nav(page) {
  if ((page === "team" || page === "history" || page === "clients") && profile?.role !== "admin") return;
  if (page === "history") loadHistory();
  document.querySelectorAll(".page").forEach(x => x.classList.toggle("hidden", x.id !== page));
  document.querySelectorAll(".nav").forEach(x => x.classList.toggle("active", x.dataset.page === page));
  document.querySelector(".nav.active")?.scrollIntoView?.({ inline: "center", block: "nearest", behavior: "smooth" });
}
document.querySelectorAll(".nav").forEach(x => x.addEventListener("click", () => nav(x.dataset.page)));
document.querySelectorAll("[data-go]").forEach(x => x.addEventListener("click", () => nav(x.dataset.go)));

/* ---------- Chargement des données (un seul à la fois) ---------- */
async function load() {
  if (!user) return;
  if (loading) { pendingLoad = true; return; } // un chargement est en cours : on en rejouera un seul après
  loading = true;
  try {
    const [a, b, c] = await Promise.all([
      db.from("cakes").select("*").order("name"),
      db.from("orders").select("*").order("pickup_date", { ascending: false }),
      db.from("clients").select("*").order("nom")
    ]);
    if (a.error) throw a.error;
    if (b.error) throw b.error;
    cakes = a.data || [];
    if (c.error) console.warn("Clients indisponibles :", c.error.message);
    clients = c.error ? [] : (c.data || []);
    orders = await purgeExpired(b.data || []);
    setStatus("");
    render();
    if (profile?.role === "admin" && !$("history").classList.contains("hidden")) loadHistory();
  } catch (e) {
    console.error(e);
    setStatus(navigator.onLine ? "Synchronisation impossible, nouvelle tentative…" : "Hors connexion — données non synchronisées");
  } finally {
    loading = false;
    if (pendingLoad) { pendingLoad = false; scheduleLoad(); }
  }
}

// Regroupe les demandes de rechargement rapprochées (évite les rafales Realtime)
function scheduleLoad(delay = 250) {
  clearTimeout(loadTimer);
  loadTimer = setTimeout(load, delay);
}

// Supprime définitivement les commandes en corbeille depuis plus de 48 h
async function purgeExpired(list) {
  const now = Date.now();
  const expired = list.filter(o => o.deleted_at && now - new Date(o.deleted_at).getTime() >= TRASH_MS);
  if (expired.length) {
    const { error } = await db.from("orders").delete().in("id", expired.map(o => o.id));
    if (error) console.warn("Purge impossible :", error.message);
  }
  const ids = new Set(expired.map(o => o.id));
  return list.filter(o => !ids.has(o.id));
}

/* ---------- Realtime ---------- */
function subscribe() {
  clearTimeout(resubTimer);
  if (!user) return;
  if (channel) { const old = channel; channel = null; db.removeChannel(old); }
  const ch = db.channel("shared-tartines")
    .on("postgres_changes", { event: "*", schema: "public", table: "cakes" }, () => scheduleLoad())
    .on("postgres_changes", { event: "*", schema: "public", table: "orders" }, () => scheduleLoad())
    .on("postgres_changes", { event: "*", schema: "public", table: "clients" }, () => scheduleLoad());
  channel = ch;
  ch.subscribe(status => {
    if (ch !== channel) return; // événement d'un ancien canal : on ignore
    if (status === "SUBSCRIBED") {
      scheduleLoad(0); // rattrape ce qui a pu être manqué pendant la coupure
    } else if (["CHANNEL_ERROR", "TIMED_OUT", "CLOSED"].includes(status)) {
      clearTimeout(resubTimer);
      resubTimer = setTimeout(subscribe, 5000);
    }
  });
}

// Retour de la connexion Internet ou de l'application au premier plan
window.addEventListener("online", () => { setStatus(""); subscribe(); scheduleLoad(0); });
window.addEventListener("offline", () => setStatus("Hors connexion — données non synchronisées"));
document.addEventListener("visibilitychange", () => { if (!document.hidden) scheduleLoad(0); });

/* ---------- Affichage ---------- */
function render() {
  const active = orders.filter(o => !o.deleted_at);
  $("todayCount").textContent = active.filter(o => o.pickup_date === today() && o.status !== "Remise au client").length;
  $("pendingCount").textContent = active.filter(o => ["À préparer", "En préparation"].includes(o.status)).length;
  $("unpaidCount").textContent = active.filter(o => o.paid === "Non réglé").length;
  $("availableCount").textContent = cakes.filter(c => c.available).length;

  // Commandes à retirer aujourd'hui (pas encore remises au client)
  const todays = active
    .filter(o => o.pickup_date === today() && o.status !== "Remise au client")
    .sort((a, b) => (a.customer || "").localeCompare(b.customer || "", "fr"));
  $("todayTable").innerHTML = todays.length
    ? todays.map(o => `<tr><td><b>${cakeLabel(o)}</b></td><td>${fmtSize(o.size)}</td><td>${esc(o.customer)}</td><td>${fmtPhone(o.phone)}</td><td>${payTag(o.paid)}</td><td>${esc(o.status)}</td><td class="note-cell">${esc(o.note || "—")}</td></tr>`).join("")
    : "<tr><td colspan=\"7\" class=\"empty\">Aucune commande à retirer aujourd'hui.</td></tr>";

  const upcoming = active
    .filter(o => o.pickup_date > today() && o.status !== "Remise au client")
    .sort((a, b) => a.pickup_date.localeCompare(b.pickup_date))
    .slice(0, 8);
  $("upcomingTable").innerHTML = upcoming.length
    ? upcoming.map(o => `<tr><td>${dateFR(o.pickup_date)}</td><td>${cakeLabel(o)}</td><td>${esc(o.customer)}</td><td>${fmtSize(o.size)}</td><td>${payTag(o.paid)}</td><td>${esc(o.status)}</td></tr>`).join("")
    : '<tr><td colspan="6" class="empty">Aucune commande à venir.</td></tr>';

  const search = $("searchOrder").value.toLowerCase().trim(), month = $("filterMonth").value;
  const filtered = active.filter(o =>
    (!search || [o.cake, o.customer, o.phone, o.seller].join(" ").toLowerCase().includes(search)) &&
    (!month || (o.pickup_date || "").startsWith(month)));
  $("ordersTable").innerHTML = filtered.length
    ? filtered.map(o => `<tr><td>${dateFR(o.pickup_date)}</td><td><b>${cakeLabel(o)}</b></td><td>${fmtSize(o.size)}</td><td>${esc(o.customer)}</td><td>${fmtPhone(o.phone)}</td><td>${esc(o.seller || "—")}</td><td>${payTag(o.paid)}</td><td><select onchange="changeStatus('${o.id}',this.value)">${["À préparer", "En préparation", "Prête", "Remise au client"].map(s => `<option ${o.status === s ? "selected" : ""}>${s}</option>`).join("")}</select></td><td><button class="action" onclick="editOrder('${o.id}')">Modifier</button> <button class="action recovered-action" onclick="markRecovered('${o.id}')">✓ Récupérée</button> <button class="action" onclick="deleteOrder('${o.id}')">Supprimer</button></td></tr>`).join("")
    : '<tr><td colspan="9" class="empty">Aucune commande trouvée.</td></tr>';

  $("availabilityGrid").innerHTML = cakes.length
    ? cakes.map(c => `<article class="cake-card">${c.photo_url ? `<img class="cake-photo" src="${esc(c.photo_url)}" alt="${esc(c.name)}">` : ""}<h3>${esc(c.name)}</h3><span class="tag ${c.available ? "green" : "red"}">${c.available ? "Disponible" : "Non disponible"}</span><p>${c.available ? "Ce gâteau peut être proposé." : esc(c.reason || "Motif non renseigné")}</p><select onchange="changeAvailability('${c.id}',this.value)"><option value="true" ${c.available ? "selected" : ""}>Disponible</option><option value="false" ${!c.available ? "selected" : ""}>Non disponible</option></select><button class="action" onclick="editCake('${c.id}')">Modifier</button></article>`).join("")
    : '<div class="empty">Aucun gâteau dans le catalogue.</div>';

  $("cakeList").innerHTML = cakes.length
    ? cakes.map(c => `<div class="cake-row"><div class="cake-row-main">${c.photo_url ? `<img class="cake-thumb" src="${esc(c.photo_url)}" alt="">` : ""}<div><b>${esc(c.name)}</b><br><small class="muted">${c.available ? "Disponible" : "Non disponible · " + esc(c.reason || "Motif non renseigné")}</small></div></div><div><button class="action" onclick="editCake('${c.id}')">Modifier</button> <button class="action" onclick="deleteCake('${c.id}')">Supprimer</button></div></div>`).join("")
    : '<div class="empty">Ajoutez vos premiers gâteaux.</div>';

  const trashed = orders.filter(o => o.deleted_at);
  $("trashList").innerHTML = trashed.length
    ? trashed.map(o => {
        const left = Math.max(0, TRASH_MS - (Date.now() - new Date(o.deleted_at).getTime()));
        return `<div class="trash-item"><div class="trash-info"><b>${cakeLabel(o)} — ${esc(o.customer)}</b><small class="muted">${dateFR(o.pickup_date)} · ${esc(o.deletion_reason || "Commande supprimée")}</small><span class="remaining-time">Suppression définitive dans ${Math.floor(left / 3600000)} h ${Math.floor(left % 3600000 / 60000)} min</span></div><div class="trash-actions"><button class="btn secondary" onclick="restoreOrder('${o.id}')">Restaurer</button><button class="btn danger" onclick="permanentDelete('${o.id}')">Supprimer définitivement</button></div></div>`;
      }).join("")
    : '<div class="empty">La corbeille est vide.</div>';

  const sel = $("orderCake"), val = sel.value;
  sel.innerHTML = '<option value="">Choisir un gâteau</option>' +
    cakes.map(c => `<option value="${esc(c.name)}" ${!c.available && c.name !== val ? "disabled" : ""}>${esc(c.name)}${c.available ? "" : " (indisponible)"}</option>`).join("");
  if ([...sel.options].some(x => x.value === val)) sel.value = val;
  fillClientSelect();
  renderClients();
  ["upcomingTable", "todayTable", "ordersTable"].forEach(i => labelCells($(i)));
}
$("searchOrder").addEventListener("input", render);
$("filterMonth").addEventListener("change", render);

/* ---------- Commandes ---------- */
const clientLabel = c => `${c.nom} ${c.prenom} — ${fmtPhoneText(c.telephone)}`;
const fmtPhoneText = v => /^0\d{9}$/.test(v) ? v.replace(/(\d{2})(?=\d)/g, "$1 ") : v;

// Liste déroulante des clients : clients valides + « Nouveau client »
function fillClientSelect(selected) {
  const sel = $("orderClient"), cur = selected ?? sel.value;
  const valid = clients.filter(c => c.etat === "valide");
  let html = '<option value="">Choisir un client</option><option value="__new__">+ Nouveau client</option>' +
    valid.map(c => `<option value="${c.id}">${esc(clientLabel(c))}</option>`).join("");
  if (editingOrder) {
    const cid = editingOrder.client_id;
    if (cid && !valid.some(c => c.id === cid)) {
      const c = clients.find(x => x.id === cid);
      html += `<option value="${cid}">${esc(c ? clientLabel(c) : editingOrder.customer)} (désactivé)</option>`;
    }
    if (!cid) html += `<option value="keep">${esc(editingOrder.customer)} (non enregistré)</option>`;
  }
  sel.innerHTML = html;
  if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
}

function toggleNewClient() {
  const on = $("orderClient").value === "__new__";
  $("newClientBox").classList.toggle("hidden", !on);
  ["clientPrenom", "clientNom", "clientPhone"].forEach(i => { $(i).required = on; if (!on) $(i).value = ""; });
}
$("orderClient").addEventListener("change", toggleNewClient);

async function createClient(prenom, nom, tel) {
  const row = { prenom: prenom.trim(), nom: nom.trim(), telephone: tel.trim() };
  if (!row.prenom || !row.nom || !row.telephone) throw new Error("Le prénom, le nom et le téléphone du client sont obligatoires.");
  const { data, error } = await db.from("clients").insert(row).select().single();
  if (error) {
    if (error.code === "23505") throw new Error("Ce client existe déjà (ou il est désactivé). Choisissez-le dans la liste ou demandez à l'administratrice.");
    throw error;
  }
  return data;
}

function resetOrder() {
  editingOrder = null;
  $("orderForm").reset();
  $("orderId").value = "";
  $("orderDate").value = today();
  $("orderQty").value = 1;
  $("seller").value = sellerName();
  $("orderFormTitle").textContent = "Nouvelle commande";
  fillClientSelect("");
  toggleNewClient();
  $("orderForm").classList.add("hidden");
}
$("newOrder").addEventListener("click", () => {
  resetOrder();
  $("orderForm").classList.remove("hidden");
  $("orderForm").scrollIntoView({ behavior: "smooth" });
});
$("cancelOrder").addEventListener("click", resetOrder);

$("orderForm").addEventListener("submit", async e => {
  e.preventDefault();
  const id = $("orderId").value;
  const choice = $("orderClient").value;
  try {
    const row = {
      pickup_date: $("orderDate").value,
      cake: $("orderCake").value,
      size: $("orderSize").value.trim(),
      quantity: parseInt($("orderQty").value, 10) || 1,
      paid: $("paid").value,
      status: $("status").value,
      note: $("note").value.trim(),
      deleted_at: null,
      deletion_reason: null
    };
    if (!/^\d*$/.test(row.size)) throw new Error("Le nombre de personnes doit être un nombre.");
    if (row.quantity < 1 || row.quantity > 99) throw new Error("Le nombre de gâteaux doit être compris entre 1 et 99.");

    if (choice === "__new__") {
      const c = await createClient($("clientPrenom").value, $("clientNom").value, $("clientPhone").value);
      row.client_id = c.id; row.customer = `${c.prenom} ${c.nom}`; row.phone = c.telephone;
    } else if (choice === "keep") {
      // client non enregistré (ancienne commande) : on garde les valeurs d'origine
    } else {
      const c = clients.find(x => x.id === choice);
      if (c) { row.client_id = c.id; row.customer = `${c.prenom} ${c.nom}`; row.phone = c.telephone; }
      else if (!(editingOrder && editingOrder.client_id === choice)) throw new Error("Choisissez un client.");
    }
    if (!id) row.seller = sellerName(); // vendeur = compte connecté (imposé aussi par la base)

    const q = id ? db.from("orders").update(row).eq("id", id) : db.from("orders").insert(row);
    const { error } = await q;
    if (error) throw error;
    resetOrder();
    await load();
    alert("Commande enregistrée et synchronisée.");
  } catch (x) { err(x); }
});

window.editOrder = id => {
  const o = orders.find(x => x.id === id && !x.deleted_at);
  if (!o) return;
  editingOrder = o;
  $("orderId").value = o.id;
  $("orderFormTitle").textContent = "Modifier la commande";
  $("orderDate").value = o.pickup_date;
  // si le gâteau n'est plus dans le catalogue, on garde quand même la valeur
  if (![...$("orderCake").options].some(x => x.value === o.cake)) {
    $("orderCake").add(new Option(o.cake, o.cake));
  }
  $("orderCake").value = o.cake;
  const n = parseInt(o.size, 10);
  $("orderSize").value = Number.isFinite(n) ? n : "";
  $("orderQty").value = o.quantity || 1;
  $("seller").value = o.seller || "";
  $("paid").value = o.paid;
  $("status").value = o.status;
  $("note").value = o.note || "";
  fillClientSelect(o.client_id || "keep");
  toggleNewClient();
  $("orderForm").classList.remove("hidden");
  $("orderForm").scrollIntoView({ behavior: "smooth" });
};

/* ---------- Corbeille (48 h) ---------- */
async function trash(id, reason) {
  const { error } = await db.from("orders")
    .update({ deleted_at: new Date().toISOString(), deletion_reason: reason })
    .eq("id", id);
  if (error) throw error;
  await load();
}
window.deleteOrder = async id => {
  if (confirm("Mettre cette commande dans la corbeille ? Suppression définitive après 48 h."))
    try { await trash(id, "Supprimée manuellement"); } catch (e) { err(e); }
};
window.markRecovered = async id => {
  if (confirm("Confirmer que le client a récupéré cette commande ?"))
    try { await trash(id, "Commande récupérée par le client"); } catch (e) { err(e); }
};
window.restoreOrder = async id => {
  const { error } = await db.from("orders").update({ deleted_at: null, deletion_reason: null }).eq("id", id);
  if (error) err(error); else load();
};
window.permanentDelete = async id => {
  if (!confirm("Suppression définitive et irréversible ?")) return;
  const { error } = await db.from("orders").delete().eq("id", id);
  if (error) err(error); else load();
};

window.changeStatus = async (id, status) => {
  const { error } = await db.from("orders").update({ status }).eq("id", id);
  if (error) { err(error); scheduleLoad(0); } else scheduleLoad();
};

/* ---------- Gâteaux ---------- */
window.changeAvailability = async (id, v) => {
  const c = cakes.find(x => x.id === id);
  if (!c) return;
  let reason = c.reason || "";
  if (v === "false" && !reason) reason = prompt("Motif de l'indisponibilité ?") || "Motif non renseigné";
  if (v === "true") reason = "";
  const { error } = await db.from("cakes").update({ available: v === "true", reason }).eq("id", id);
  if (error) { err(error); scheduleLoad(0); } else scheduleLoad();
};

function resetCake() {
  $("cakeForm").reset();
  $("cakeId").value = "";
  $("cakeFormTitle").textContent = "Ajouter un gâteau";
  $("cakePreview").src = "";
  $("cakePreview").classList.add("hidden");
  photoFile = null;
  $("cakeForm").classList.add("hidden");
}
$("newCake").addEventListener("click", () => { resetCake(); $("cakeForm").classList.remove("hidden"); });
$("cancelCake").addEventListener("click", resetCake);
$("cakePhoto").addEventListener("change", () => {
  photoFile = $("cakePhoto").files[0] || null;
  if (photoFile) {
    $("cakePreview").src = URL.createObjectURL(photoFile);
    $("cakePreview").classList.remove("hidden");
  }
});

async function uploadPhoto(file, id) {
  const ext = (file.name.split(".").pop() || "jpg").replace(/[^a-z0-9]/gi, "");
  const path = `${id}/${Date.now()}.${ext}`;
  const { error } = await db.storage.from("cake-photos").upload(path, file, { contentType: file.type, upsert: true });
  if (error) throw error;
  return db.storage.from("cake-photos").getPublicUrl(path).data.publicUrl;
}

$("cakeForm").addEventListener("submit", async e => {
  e.preventDefault();
  const id = $("cakeId").value || uid();
  const old = cakes.find(x => x.id === id);
  const available = $("cakeAvailable").value === "true";
  const row = {
    id,
    name: $("cakeName").value.trim(),
    available,
    reason: available ? "" : ($("cakeReason").value.trim() || "Motif non renseigné"),
    photo_url: old?.photo_url || null
  };
  try {
    if (photoFile) row.photo_url = await uploadPhoto(photoFile, id);
    const { error } = await db.from("cakes").upsert(row);
    if (error) throw error;
    resetCake();
    await load();
    alert("Gâteau enregistré et synchronisé.");
  } catch (x) { err(x); }
});

window.editCake = id => {
  const c = cakes.find(x => x.id === id);
  if (!c) return;
  $("cakeId").value = c.id;
  $("cakeName").value = c.name;
  $("cakeAvailable").value = String(c.available);
  $("cakeReason").value = c.reason || "";
  $("cakeFormTitle").textContent = "Modifier le gâteau";
  if (c.photo_url) {
    $("cakePreview").src = c.photo_url;
    $("cakePreview").classList.remove("hidden");
  }
  $("cakeForm").classList.remove("hidden");
  $("cakeForm").scrollIntoView({ behavior: "smooth" });
};
window.deleteCake = async id => {
  const c = cakes.find(x => x.id === id);
  if (!c || !confirm(`Supprimer ${c.name} du catalogue ?`)) return;
  const { error } = await db.from("cakes").delete().eq("id", id);
  if (error) err(error); else load();
};

/* ---------- Export CSV ---------- */
$("exportCsv").addEventListener("click", () => {
  const heads = ["Date de retrait", "Gâteau", "Nombre de gâteaux", "Nombre de personnes", "Client", "Téléphone", "Vendeur", "Paiement", "État", "Remarque"];
  const rows = orders.filter(o => !o.deleted_at).map(o => [o.pickup_date, o.cake, o.quantity || 1, o.size, o.customer, o.phone, o.seller, o.paid, o.status, o.note]);
  const csv = [heads, ...rows].map(r => r.map(v => `"${String(v ?? "").replace(/"/g, '""')}"`).join(";")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `commandes-${today()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
});

/* ---------- Connexion / session ---------- */
function showLogin(on) {
  $("loginScreen").classList.toggle("hidden", !on);
  document.body.classList.toggle("locked", on);
}

async function startApp(session) {
  const { data, error } = await db.from("profiles").select("*").eq("id", session.user.id).maybeSingle();
  if (error || !data) {
    await db.auth.signOut();
    stopApp();
    $("loginError").textContent = error ? "Erreur : " + error.message : "Ce compte n'est pas autorisé.";
    return false;
  }
  user = session.user;
  profile = data;
  $("userBadge").textContent = `${data.prenom} ${data.nom}${data.role === "admin" ? " · Admin" : ""}`;
  $("navTeam").classList.toggle("hidden", data.role !== "admin");
  $("navHistory").classList.toggle("hidden", data.role !== "admin");
  $("navClients").classList.toggle("hidden", data.role !== "admin");
  showLogin(false);
  load();
  subscribe();
  loadTeam();
  return true;
}

function stopApp() {
  clearTimeout(loadTimer);
  clearTimeout(resubTimer);
  if (channel) { const old = channel; channel = null; db.removeChannel(old); }
  user = null; profile = null; cakes = []; orders = []; clients = []; editingOrder = null;
  setStatus("");
  $("navTeam").classList.add("hidden");
  $("navHistory").classList.add("hidden");
  $("navClients").classList.add("hidden");
  nav("dashboard");
  showLogin(true);
}

$("loginForm").addEventListener("submit", async e => {
  e.preventDefault();
  $("loginError").textContent = "";
  const { data, error } = await db.auth.signInWithPassword({
    email: pseudoToEmail($("loginPseudo").value),
    password: $("loginPassword").value
  });
  if (error) {
    $("loginError").textContent = /invalid/i.test(error.message) ? "Pseudo ou mot de passe incorrect." : "Erreur : " + error.message;
    return;
  }
  $("loginPassword").value = "";
  await startApp(data.session);
});

$("logoutButton").addEventListener("click", async () => {
  await db.auth.signOut();
  stopApp();
});

$("passwordButton").addEventListener("click", async () => {
  const p = prompt("Nouveau mot de passe (8 caractères minimum) :");
  if (p === null) return;
  if (p.length < 8) { alert("Le mot de passe doit contenir au moins 8 caractères."); return; }
  const { error } = await db.auth.updateUser({ password: p });
  if (error) err(error); else alert("Mot de passe modifié.");
});

// Session expirée ou fermée depuis un autre onglet
db.auth.onAuthStateChange(event => { if (event === "SIGNED_OUT" && user) stopApp(); });

/* ---------- Équipe (administrateur) ---------- */
async function loadTeam() {
  if (profile?.role !== "admin") return;
  const { data, error } = await db.from("profiles").select("*").order("created_at");
  if (error) { console.error(error); return; }
  $("teamList").innerHTML = (data || []).map(p => {
    const isMe = p.id === user?.id;
    const isAdmin = p.role === "admin";
    let buttons = "";
    if (!isMe && !p.protected) {
      buttons = isAdmin
        ? `<button class="action" onclick="setMemberRole('${p.id}','member')">Retirer admin</button>`
        : `<button class="action" onclick="setMemberRole('${p.id}','admin')">Passer admin</button> <button class="action" onclick="resetMemberPassword('${p.id}')">Nouveau mot de passe</button> <button class="action" onclick="deleteMember('${p.id}')">Supprimer</button>`;
    }
    return `<div class="cake-row"><div><b>${esc(p.prenom)} ${esc(p.nom)}</b> <span class="tag ${isAdmin ? "" : "green"}">${isAdmin ? "Admin" : "Membre"}</span>${p.protected ? ' <span class="tag">Protégé</span>' : ""}${isMe ? ' <small class="muted">(vous)</small>' : ""}<br><small class="muted">Pseudo : ${esc(p.pseudo)}</small></div><div>${buttons}</div></div>`;
  }).join("");
}

// Aperçu du pseudo (la numérotation éventuelle est calculée par la base)
const slug = v => String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
function pseudoPreview() {
  const pre = slug($("teamPrenom").value).replace(/[^A-Za-z0-9]/g, "");
  const nom = slug($("teamNom").value).replace(/[^A-Za-z]/g, "");
  $("pseudoPreview").textContent = pre && nom
    ? `Pseudo créé automatiquement : ${pre.charAt(0).toUpperCase() + pre.slice(1).toLowerCase()}${nom.charAt(0).toUpperCase()} (un chiffre est ajouté s'il existe déjà)`
    : "Le pseudo est créé automatiquement : prénom + initiale du nom (ex. EmilieL).";
}
$("teamPrenom").addEventListener("input", pseudoPreview);
$("teamNom").addEventListener("input", pseudoPreview);
pseudoPreview();

$("teamForm").addEventListener("submit", async e => {
  e.preventDefault();
  const { data, error } = await db.rpc("create_member", {
    p_nom: $("teamNom").value.trim(),
    p_prenom: $("teamPrenom").value.trim(),
    p_password: $("teamPassword").value
  });
  if (error) { err(error); return; }
  $("teamForm").reset();
  pseudoPreview();
  await loadTeam();
  alert(`Compte créé.\nPseudo : ${data}\nCommuniquez le pseudo et le mot de passe à la personne.`);
});

window.setMemberRole = async (id, role) => {
  const msg = role === "admin"
    ? "Donner les droits d'administrateur à ce membre ? Il pourra créer et supprimer des comptes."
    : "Retirer les droits d'administrateur à cette personne ?";
  if (!confirm(msg)) return;
  const { error } = await db.rpc("set_member_role", { p_id: id, p_role: role });
  if (error) err(error); else loadTeam();
};
window.resetMemberPassword = async id => {
  const p = prompt("Nouveau mot de passe du membre (8 caractères minimum) :");
  if (p === null) return;
  const { error } = await db.rpc("set_member_password", { p_id: id, p_password: p });
  if (error) err(error); else alert("Mot de passe modifié.");
};
window.deleteMember = async id => {
  if (!confirm("Supprimer ce compte ? Cette personne ne pourra plus se connecter.")) return;
  const { error } = await db.rpc("delete_member", { p_id: id });
  if (error) err(error); else loadTeam();
};

/* ---------- Clients (administrateur) ---------- */
function renderClients() {
  if (profile?.role !== "admin") return;
  const q = $("clientSearch").value.toLowerCase().trim(), f = $("clientFilter").value;
  const rows = clients.filter(c => (!f || c.etat === f) && (!q || [c.nom, c.prenom, c.telephone].join(" ").toLowerCase().includes(q)));
  $("clientsTable").innerHTML = rows.length
    ? rows.map(c => {
        const ok = c.etat === "valide";
        const n = orders.filter(o => o.client_id === c.id && !o.deleted_at).length;
        return `<tr><td><b>${esc(c.nom)}</b></td><td>${esc(c.prenom)}</td><td>${esc(fmtPhoneText(c.telephone))}</td><td>${n}</td><td><span class="tag ${ok ? "green" : "red"}">${ok ? "Valide" : "Non valide"}</span></td><td><button class="action" onclick="editClient('${c.id}')">Modifier</button> <button class="action" onclick="toggleClient('${c.id}')">${ok ? "Désactiver" : "Activer"}</button></td></tr>`;
      }).join("")
    : '<tr><td colspan="6" class="empty">Aucun client.</td></tr>';
  labelCells($("clientsTable"));
}
$("clientSearch").addEventListener("input", renderClients);
$("clientFilter").addEventListener("change", renderClients);

function resetClientForm() {
  $("clientForm").reset();
  $("cfId").value = "";
  $("clientFormTitle").textContent = "Ajouter un client";
  $("clientForm").classList.add("hidden");
}
$("newClient").addEventListener("click", () => { resetClientForm(); $("clientForm").classList.remove("hidden"); });
$("cancelClient").addEventListener("click", resetClientForm);

$("clientForm").addEventListener("submit", async e => {
  e.preventDefault();
  const id = $("cfId").value;
  const row = {
    prenom: $("cfPrenom").value.trim(),
    nom: $("cfNom").value.trim(),
    telephone: $("cfPhone").value.trim(),
    etat: $("cfEtat").value
  };
  try {
    const q = id ? db.from("clients").update(row).eq("id", id) : db.from("clients").insert(row);
    const { error } = await q;
    if (error) throw error.code === "23505" ? new Error("Ce client existe déjà.") : error;
    resetClientForm();
    await load();
  } catch (x) { err(x); }
});

window.editClient = id => {
  const c = clients.find(x => x.id === id);
  if (!c) return;
  $("cfId").value = c.id;
  $("cfPrenom").value = c.prenom;
  $("cfNom").value = c.nom;
  $("cfPhone").value = c.telephone;
  $("cfEtat").value = c.etat;
  $("clientFormTitle").textContent = "Modifier le client";
  $("clientForm").classList.remove("hidden");
  $("clientForm").scrollIntoView({ behavior: "smooth" });
};

window.toggleClient = async id => {
  const c = clients.find(x => x.id === id);
  if (!c) return;
  const etat = c.etat === "valide" ? "non_valide" : "valide";
  const msg = etat === "non_valide"
    ? `Désactiver ${c.prenom} ${c.nom} ? Il ne pourra plus être choisi pour une nouvelle commande.`
    : `Réactiver ${c.prenom} ${c.nom} ?`;
  if (!confirm(msg)) return;
  const { error } = await db.from("clients").update({ etat }).eq("id", id);
  if (error) err(error); else load();
};

/* ---------- Historique (administrateur) ---------- */
const ACTIONS = {
  order_created: ["Commande enregistrée", "green"],
  order_updated: ["Commande modifiée", ""],
  order_status: ["État modifié", ""],
  order_paid: ["Paiement modifié", ""],
  order_recovered: ["Commande récupérée", "green"],
  order_trashed: ["Mise à la corbeille", "red"],
  order_restored: ["Commande restaurée", "green"],
  order_deleted: ["Suppression définitive", "red"],
  order_purged: ["Purge automatique (48 h)", "red"],
  cake_created: ["Gâteau ajouté", "green"],
  cake_updated: ["Gâteau modifié", ""],
  cake_availability: ["Disponibilité modifiée", ""],
  cake_deleted: ["Gâteau supprimé", "red"],
  member_created: ["Compte créé", "green"],
  member_deleted: ["Compte supprimé", "red"],
  member_role: ["Rôle modifié", ""],
  member_password: ["Mot de passe réinitialisé", ""],
  client_created: ["Client ajouté", "green"],
  client_updated: ["Client modifié", ""],
  client_state: ["Client activé / désactivé", ""]
};
let historyRows = [];

async function loadHistory() {
  if (profile?.role !== "admin") return;
  const { data, error } = await db.from("history").select("*").order("created_at", { ascending: false }).limit(500);
  if (error) {
    console.error(error);
    $("historyTable").innerHTML = `<tr><td colspan="4" class="empty">Impossible de charger l'historique : ${esc(error.message)}</td></tr>`;
    return;
  }
  historyRows = data || [];
  const sel = $("historyUser"), cur = sel.value;
  const users = [...new Set(historyRows.map(h => h.user_label))].sort((a, b) => a.localeCompare(b, "fr"));
  sel.innerHTML = '<option value="">Tous les comptes</option>' + users.map(u => `<option value="${esc(u)}">${esc(u)}</option>`).join("");
  if (users.includes(cur)) sel.value = cur;
  renderHistory();
}

function renderHistory() {
  const q = $("historySearch").value.toLowerCase().trim(), u = $("historyUser").value;
  const rows = historyRows.filter(h =>
    (!u || h.user_label === u) &&
    (!q || [h.user_label, h.summary, (ACTIONS[h.action] || [h.action])[0]].join(" ").toLowerCase().includes(q)));
  $("historyTable").innerHTML = rows.length
    ? rows.map(h => {
        const [label, cls] = ACTIONS[h.action] || [h.action, ""];
        const when = new Date(h.created_at).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
        return `<tr><td>${when}</td><td><b>${esc(h.user_label)}</b></td><td><span class="tag ${cls}">${esc(label)}</span></td><td class="history-detail">${esc(h.summary)}</td></tr>`;
      }).join("")
    : '<tr><td colspan="4" class="empty">Aucune action enregistrée.</td></tr>';
  labelCells($("historyTable"));
}
$("historySearch").addEventListener("input", renderHistory);
$("historyUser").addEventListener("change", renderHistory);

/* ---------- Démarrage ---------- */
async function init() {
  $("today").textContent = new Date().toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  $("orderDate").value = today();
  $("year").textContent = new Date().getFullYear();

  const { data: { session } } = await db.auth.getSession();
  if (session) await startApp(session); else showLogin(true);

  // Filet de sécurité : rechargement périodique si l'onglet est visible et la tablette en ligne
  setInterval(() => { if (user && !document.hidden && navigator.onLine) scheduleLoad(0); }, POLL_MS);
  // Met à jour le compte à rebours de la corbeille
  setInterval(() => { if (user && !document.hidden) render(); }, 60 * 1000);
}
init();

// Application installable (icône sur la tablette / le PC)
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(console.error));
}