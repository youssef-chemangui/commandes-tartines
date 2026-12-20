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

let cakes = [], orders = [];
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
  document.querySelectorAll(".page").forEach(x => x.classList.toggle("hidden", x.id !== page));
  document.querySelectorAll(".nav").forEach(x => x.classList.toggle("active", x.dataset.page === page));
}
document.querySelectorAll(".nav").forEach(x => x.addEventListener("click", () => nav(x.dataset.page)));
document.querySelectorAll("[data-go]").forEach(x => x.addEventListener("click", () => nav(x.dataset.go)));

/* ---------- Chargement des données (un seul à la fois) ---------- */
async function load() {
  if (loading) { pendingLoad = true; return; } // un chargement est en cours : on en rejouera un seul après
  loading = true;
  try {
    const [a, b] = await Promise.all([
      db.from("cakes").select("*").order("name"),
      db.from("orders").select("*").order("pickup_date", { ascending: false })
    ]);
    if (a.error) throw a.error;
    if (b.error) throw b.error;
    cakes = a.data || [];
    orders = await purgeExpired(b.data || []);
    setStatus("");
    render();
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
  if (channel) { const old = channel; channel = null; db.removeChannel(old); }
  const ch = db.channel("shared-tartines")
    .on("postgres_changes", { event: "*", schema: "public", table: "cakes" }, () => scheduleLoad())
    .on("postgres_changes", { event: "*", schema: "public", table: "orders" }, () => scheduleLoad());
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
    ? todays.map(o => `<tr><td><b>${esc(o.cake)}</b></td><td>${esc(o.size || "—")}</td><td>${esc(o.customer)}</td><td>${esc(o.phone || "—")}</td><td>${payTag(o.paid)}</td><td>${esc(o.status)}</td><td class="note-cell">${esc(o.note || "—")}</td></tr>`).join("")
    : "<tr><td colspan=\"7\" class=\"empty\">Aucune commande à retirer aujourd'hui.</td></tr>";

  const upcoming = active
    .filter(o => o.pickup_date > today() && o.status !== "Remise au client")
    .sort((a, b) => a.pickup_date.localeCompare(b.pickup_date))
    .slice(0, 8);
  $("upcomingTable").innerHTML = upcoming.length
    ? upcoming.map(o => `<tr><td>${dateFR(o.pickup_date)}</td><td>${esc(o.cake)}</td><td>${esc(o.customer)}</td><td>${esc(o.size || "—")}</td><td>${payTag(o.paid)}</td><td>${esc(o.status)}</td></tr>`).join("")
    : '<tr><td colspan="6" class="empty">Aucune commande à venir.</td></tr>';

  const search = $("searchOrder").value.toLowerCase().trim(), month = $("filterMonth").value;
  const filtered = active.filter(o =>
    (!search || [o.cake, o.customer, o.phone, o.seller].join(" ").toLowerCase().includes(search)) &&
    (!month || (o.pickup_date || "").startsWith(month)));
  $("ordersTable").innerHTML = filtered.length
    ? filtered.map(o => `<tr><td>${dateFR(o.pickup_date)}</td><td><b>${esc(o.cake)}</b></td><td>${esc(o.size || "—")}</td><td>${esc(o.customer)}</td><td>${esc(o.phone || "—")}</td><td>${esc(o.seller || "—")}</td><td>${payTag(o.paid)}</td><td><select onchange="changeStatus('${o.id}',this.value)">${["À préparer", "En préparation", "Prête", "Remise au client"].map(s => `<option ${o.status === s ? "selected" : ""}>${s}</option>`).join("")}</select></td><td><button class="action" onclick="editOrder('${o.id}')">Modifier</button> <button class="action recovered-action" onclick="markRecovered('${o.id}')">✓ Récupérée</button> <button class="action" onclick="deleteOrder('${o.id}')">Supprimer</button></td></tr>`).join("")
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
        return `<div class="trash-item"><div class="trash-info"><b>${esc(o.cake)} — ${esc(o.customer)}</b><small class="muted">${dateFR(o.pickup_date)} · ${esc(o.deletion_reason || "Commande supprimée")}</small><span class="remaining-time">Suppression définitive dans ${Math.floor(left / 3600000)} h ${Math.floor(left % 3600000 / 60000)} min</span></div><div class="trash-actions"><button class="btn secondary" onclick="restoreOrder('${o.id}')">Restaurer</button><button class="btn danger" onclick="permanentDelete('${o.id}')">Supprimer définitivement</button></div></div>`;
      }).join("")
    : '<div class="empty">La corbeille est vide.</div>';

  const sel = $("orderCake"), val = sel.value;
  sel.innerHTML = '<option value="">Choisir un gâteau</option>' +
    cakes.map(c => `<option value="${esc(c.name)}" ${!c.available && c.name !== val ? "disabled" : ""}>${esc(c.name)}${c.available ? "" : " (indisponible)"}</option>`).join("");
  if ([...sel.options].some(x => x.value === val)) sel.value = val;
}
$("searchOrder").addEventListener("input", render);
$("filterMonth").addEventListener("change", render);

/* ---------- Commandes ---------- */
function resetOrder() {
  $("orderForm").reset();
  $("orderId").value = "";
  $("orderDate").value = today();
  $("orderFormTitle").textContent = "Nouvelle commande";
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
  const row = {
    pickup_date: $("orderDate").value,
    cake: $("orderCake").value,
    size: $("orderSize").value.trim(),
    customer: $("customer").value.trim(),
    phone: $("phone").value.trim(),
    seller: $("seller").value.trim(),
    paid: $("paid").value,
    status: $("status").value,
    note: $("note").value.trim(),
    deleted_at: null,
    deletion_reason: null
  };
  try {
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
  $("orderId").value = o.id;
  $("orderFormTitle").textContent = "Modifier la commande";
  $("orderDate").value = o.pickup_date;
  // si le gâteau n'est plus dans le catalogue, on garde quand même la valeur
  if (![...$("orderCake").options].some(x => x.value === o.cake)) {
    $("orderCake").add(new Option(o.cake, o.cake));
  }
  $("orderCake").value = o.cake;
  $("orderSize").value = o.size || "";
  $("customer").value = o.customer;
  $("phone").value = o.phone || "";
  $("seller").value = o.seller || "";
  $("paid").value = o.paid;
  $("status").value = o.status;
  $("note").value = o.note || "";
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
  const heads = ["Date de retrait", "Gâteau", "Nombre de personnes", "Client", "Téléphone", "Vendeur", "Paiement", "État", "Remarque"];
  const rows = orders.filter(o => !o.deleted_at).map(o => [o.pickup_date, o.cake, o.size, o.customer, o.phone, o.seller, o.paid, o.status, o.note]);
  const csv = [heads, ...rows].map(r => r.map(v => `"${String(v ?? "").replace(/"/g, '""')}"`).join(";")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `commandes-${today()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
});

/* ---------- Démarrage (accès direct, sans connexion) ---------- */
function init() {
  // Si l'ancien écran de connexion / bouton de déconnexion existent encore dans le HTML, on les masque.
  $("loginScreen")?.classList.add("hidden");
  $("logoutButton")?.classList.add("hidden");

  $("today").textContent = new Date().toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  $("orderDate").value = today();

  load();
  subscribe();

  // Filet de sécurité : rechargement périodique si l'onglet est visible et la tablette en ligne
  setInterval(() => { if (!document.hidden && navigator.onLine) scheduleLoad(0); }, POLL_MS);
  // Met à jour le compte à rebours de la corbeille
  setInterval(() => { if (!document.hidden) render(); }, 60 * 1000);
}
init();