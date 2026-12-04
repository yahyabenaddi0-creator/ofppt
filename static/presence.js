const $ = (selector) => document.querySelector(selector);
const params = new URLSearchParams(location.search);
const token = params.get("token") || "";
let personRecord = null;

function localDate() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}
function formatDate(value) {
  const date = new Date(`${value}T12:00:00`);
  return new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(date);
}
function statusName(status) {
  return ({ present: "Présent", absent: "Absent", late: "En retard", excused: "Absence justifiée" })[status] || "Non renseigné";
}
function statusClass(status) {
  return ({ present: "status-present", absent: "status-absent", late: "status-late", excused: "status-excused" })[status] || "status-empty";
}
function toast(message) {
  const element = $("#toast"); element.textContent = message; element.classList.add("visible");
  clearTimeout(toast.timer); toast.timer = setTimeout(() => element.classList.remove("visible"), 2600);
}
async function api(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { "Content-Type": "application/json", ...(options.headers || {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Impossible de charger cette page.");
  return data;
}

function render(data) {
  personRecord = data;
  const person = data.stagiaire;
  $("#trainee-id").textContent = person.matricule || "Carte stagiaire";
  $("#trainee-name").textContent = person.nom_complet;
  $("#trainee-course").textContent = [person.etablissement, person.filiere, person.groupe].filter(Boolean).join(" · ");
  if (person.photo) {
    const image = document.createElement("img"); image.src = person.photo; image.alt = ""; $("#trainee-photo").replaceChildren(image);
  } else $("#trainee-photo").textContent = (person.nom_complet || "O").split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toLocaleUpperCase("fr-FR");

  const record = data.presence_du_jour;
  const status = $("#today-status"); status.className = `today-status ${statusClass(record?.statut)}`; status.textContent = statusName(record?.statut);
  $("#today-date").textContent = formatDate(data.date);
  const button = $("#checkin-button");
  if (record?.heure_arrivee) $("#today-message").textContent = `Enregistrée à ${record.heure_arrivee}${record.statut === "late" ? " · retard signalé" : ""}.`;
  else if (record?.statut === "absent" || record?.statut === "excused") $("#today-message").textContent = "Une absence a été notée aujourd’hui. Confirmer votre présence la mettra à jour.";
  else if (record) $("#today-message").textContent = record.note || "Votre situation du jour a été enregistrée.";
  else if (!data.session_ouverte) $("#today-message").textContent = "Le pointage de votre groupe n’est pas ouvert pour le moment.";
  else $("#today-message").textContent = "Aucune présence enregistrée pour aujourd’hui.";
  const alreadyPresent = Boolean(record?.heure_arrivee && record.statut === "present");
  button.disabled = alreadyPresent || !data.session_ouverte;
  button.textContent = alreadyPresent ? "Présence confirmée" : data.session_ouverte ? "Confirmer ma présence" : "Pointage non ouvert";

  const totals = data.totaux_mois || {};
  $("#count-present").textContent = totals.present || 0;
  $("#count-absent").textContent = (totals.absent || 0) + (totals.excused || 0);
  $("#count-late").textContent = totals.late || 0;
  const date = new Date(`${data.date}T12:00:00`);
  $("#history-month").textContent = new Intl.DateTimeFormat("fr-FR", { month: "long", year: "numeric" }).format(date);
  const history = $("#history-list"); history.replaceChildren();
  if (!data.historique.length) {
    const empty = document.createElement("p"); empty.className = "history-empty"; empty.textContent = "Aucune présence ou absence enregistrée pour le moment."; history.append(empty);
  } else {
    for (const item of data.historique) {
      const row = document.createElement("div"); row.className = "history-row";
      const left = document.createElement("div"); left.className = "history-date"; const dateLabel = document.createElement("strong"); dateLabel.textContent = formatDate(item.date_presence); const note = document.createElement("small"); note.textContent = item.note || (item.heure_arrivee ? `Heure d’arrivée : ${item.heure_arrivee}` : ""); left.append(dateLabel, note);
      const badge = document.createElement("span"); badge.className = `history-status ${statusClass(item.statut)}`; badge.textContent = statusName(item.statut); row.append(left, badge); history.append(row);
    }
  }
  $("#loading-card").hidden = true; $("#error-card").hidden = true;
  $("#trainee-card").hidden = false; $("#attendance-stats").hidden = false; $("#history-card").hidden = false;
}

async function load() {
  if (!token) { $("#loading-card").hidden = true; $("#error-card").hidden = false; return; }
  try { render(await api(`/api/presence?token=${encodeURIComponent(token)}&date=${localDate()}`)); }
  catch (error) { $("#loading-card").hidden = true; $("#error-card").hidden = false; $("#error-message").textContent = error.message; }
}

$("#checkin-button").addEventListener("click", async () => {
  const button = $("#checkin-button"); button.disabled = true; button.textContent = "Enregistrement…";
  try { await api("/api/presence", { method: "POST", body: JSON.stringify({ token, date: localDate() }) }); render(await api(`/api/presence?token=${encodeURIComponent(token)}&date=${localDate()}`)); toast("Présence enregistrée."); }
  catch (error) { button.disabled = false; button.textContent = "Confirmer ma présence"; toast(error.message); }
});

load();
