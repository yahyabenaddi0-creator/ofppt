const currentYear = new Date().getFullYear();
const schoolYearStart = new Date().getMonth() >= 8 ? currentYear : currentYear - 1;
const defaultSchoolYear = `${schoolYearStart} / ${schoolYearStart + 1}`;
const defaultValidity = `${schoolYearStart + 1}-07`;
const defaultSettings = { institution: "OFPPT", subtitle: "Office de la Formation Professionnelle et de la Promotion du Travail", academicYear: defaultSchoolYear, logo: "" };
const state = { trainees: [], search: "", photo: "", logo: "", editingId: null, activeBadge: null, settings: { ...defaultSettings } };
const $ = (selector, root = document) => root.querySelector(selector);
const rows = $("#trainee-rows");
const form = $("#trainee-form");
const toast = $("#toast");
const field = (name) => form.elements.namedItem(name);

function escapeText(value = "") { return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]); }
function formatDate(value) { if (!value) return "—"; const date = new Date(`${value}T12:00:00`); return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "short", year: "numeric" }).format(date); }
function initials(name = "") { return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0] || "").join("").toLocaleUpperCase("fr-FR") || "S"; }
function showToast(message) { toast.textContent = message; toast.classList.add("visible"); clearTimeout(showToast.timer); showToast.timer = setTimeout(() => toast.classList.remove("visible"), 2600); }
function setError(element, message = "") { element.textContent = message; element.hidden = !message; }
function openModal(id) { const modal = document.getElementById(id); modal.hidden = false; document.body.style.overflow = "hidden"; const focusable = modal.querySelector("input:not([type=hidden]),button"); setTimeout(() => focusable?.focus(), 30); }
function closeModal(id) { document.getElementById(id).hidden = true; document.body.style.overflow = ""; }

async function api(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { "Content-Type": "application/json", ...(options.headers || {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Une erreur est survenue.");
  return data;
}

async function loadTrainees() {
  try { state.trainees = await api("/api/stagiaires"); render(); }
  catch (error) { showToast(error.message); }
}

function visibleTrainees() {
  const needle = state.search.trim().toLocaleLowerCase("fr-FR");
  if (!needle) return state.trainees;
  return state.trainees.filter((person) => [person.nom_complet, person.filiere, person.etablissement, person.groupe, person.matricule, person.cef, person.cin].some((value) => String(value || "").toLocaleLowerCase("fr-FR").includes(needle)));
}

function render() {
  const filtered = visibleTrainees();
  $("#stat-total").textContent = state.trainees.length;
  $("#stat-tracks").textContent = new Set(state.trainees.map((person) => person.filiere.trim().toLocaleLowerCase("fr-FR")).filter(Boolean)).size;
  $("#stat-badges").textContent = state.trainees.length;
  $("#nav-count").textContent = state.trainees.length;
  $("#rows-label").textContent = `${filtered.length} ${filtered.length === 1 ? "stagiaire" : "stagiaires"}`;
  $("#table-summary").textContent = state.search ? `${filtered.length} résultat${filtered.length === 1 ? "" : "s"}` : `Affichage de ${filtered.length} stagiaire${filtered.length === 1 ? "" : "s"}`;
  rows.replaceChildren();
  for (const person of filtered) {
    const tr = document.createElement("tr");
    const avatar = person.photo ? `<img class="person-avatar" src="${escapeText(person.photo)}" alt="">` : `<span class="person-avatar">${escapeText(initials(person.nom_complet))}</span>`;
    tr.innerHTML = `<td><div class="person-cell">${avatar}<div><span class="person-name">${escapeText(person.nom_complet)}</span><span class="person-sub">${person.cin ? `CIN : ${escapeText(person.cin)}` : "Inscription stagiaire"}</span></div></div></td><td><span class="track-pill" title="${escapeText(person.filiere)}">${escapeText(person.filiere)}</span></td><td>${escapeText(person.groupe || "—")}</td><td><span class="matricule">${escapeText(person.matricule)}</span></td><td>${escapeText(formatDate(person.date_inscription))}</td><td><span class="row-actions"><button class="row-action" data-action="badge" data-id="${person.id}" title="Aperçu du badge" aria-label="Aperçu du badge">▣</button><button class="row-action" data-action="edit" data-id="${person.id}" title="Modifier" aria-label="Modifier">✎</button><button class="row-action delete" data-action="delete" data-id="${person.id}" title="Supprimer" aria-label="Supprimer">⌫</button></span></td>`;
    rows.append(tr);
  }
  const empty = $("#empty-state");
  empty.hidden = filtered.length > 0;
  if (!state.trainees.length) { $("#empty-title").textContent = "Votre liste est prête à commencer"; $("#empty-text").textContent = "Ajoutez votre premier stagiaire pour générer son badge."; $("#empty-add").hidden = false; }
  else if (!filtered.length) { $("#empty-title").textContent = "Aucun résultat"; $("#empty-text").textContent = "Essayez un autre nom, une autre filière ou un matricule."; $("#empty-add").hidden = true; }
}

function startCreate() {
  state.editingId = null; state.photo = ""; form.reset(); field("id").value = ""; field("date_inscription").value = new Date().toISOString().slice(0, 10); field("validite").value = defaultValidity;
  $("#form-title").textContent = "Nouvelle inscription"; $("#save-trainee").textContent = "Enregistrer le stagiaire"; $("#photo-name").textContent = "Aucun fichier"; setError($("#form-error")); openModal("trainee-modal");
}

function startEdit(person) {
  state.editingId = person.id; state.photo = person.photo || ""; form.reset();
  for (const name of ["nom_complet", "filiere", "etablissement", "qualification", "groupe", "cin", "cef", "date_naissance", "date_inscription", "validite"]) field(name).value = person[name] || "";
  field("id").value = person.id; $("#form-title").textContent = "Modifier le dossier"; $("#save-trainee").textContent = "Enregistrer les modifications";
  $("#photo-name").textContent = person.photo ? "Photo enregistrée" : "Aucun fichier"; setError($("#form-error")); openModal("trainee-modal");
}

function badgeCode(person) {
  const match = String(person.matricule || "").match(/(?:STG|OFPPT-DD)-(\d{4})-(\d+)/);
  const year = match?.[1] || currentYear;
  const sequence = match?.[2] || String(person.id || 0);
  return `OFPPT-DD-${year}-${sequence.padStart(4, "0")}`;
}

function addText(parent, className, text) {
  const element = document.createElement("div"); element.className = className; element.textContent = text; parent.append(element); return element;
}

function makeBadge(person) {
  const card = document.createElement("article"); card.className = "id-card";
  const header = document.createElement("header"); header.className = "badge-header";
  const cap = document.createElement("span"); cap.className = "badge-cap";
  const headContent = document.createElement("div"); headContent.className = "badge-head-content";
  const logoFrame = document.createElement("div"); logoFrame.className = "badge-logo-frame";
  if (state.settings.logo) { const logo = document.createElement("img"); logo.className = "badge-logo"; logo.src = state.settings.logo; logo.alt = "Logo de l’établissement"; logoFrame.append(logo); }
  else { const mark = document.createElement("span"); mark.className = "badge-logo-fallback"; mark.textContent = "◉"; logoFrame.append(mark); }
  const brand = document.createElement("div"); brand.className = "badge-brand";
  addText(brand, "badge-institution", state.settings.institution || "OFPPT");
  addText(brand, "badge-subtitle", state.settings.subtitle || defaultSettings.subtitle);
  const year = addText(headContent, "badge-year", state.settings.academicYear || defaultSchoolYear);
  headContent.prepend(logoFrame, brand);
  const greenLine = document.createElement("span"); greenLine.className = "badge-green-line";
  header.append(cap, headContent, greenLine);

  const portrait = document.createElement("div"); portrait.className = "badge-portrait";
  if (person.photo) { const photo = document.createElement("img"); photo.className = "badge-photo"; photo.src = person.photo; photo.alt = `Photo de ${person.nom_complet}`; portrait.append(photo); }
  else { const blank = document.createElement("div"); blank.className = "badge-photo-empty"; blank.textContent = initials(person.nom_complet)[0] || "S"; portrait.append(blank); }
  const status = addText(card, "badge-status", "STAGIAIRE");
  const name = addText(card, "badge-name", person.nom_complet);
  const course = document.createElement("div"); course.className = "badge-course";
  const courseIcon = addText(course, "badge-course-icon", "‹›");
  const courseText = addText(course, "badge-course-text", person.filiere || "Filière");
  const subtitle = addText(card, "badge-school-line", `${person.etablissement || "OFPPT"} • ${person.qualification || "Stagiaire"}`);

  const details = document.createElement("div"); details.className = "badge-fields";
  for (const [label, value] of [["N° CEF", person.cef || person.matricule], ["GROUPE", person.groupe || "—"], ["VALIDITÉ", person.validite ? person.validite.slice(5, 7) + "/" + person.validite.slice(0, 4) : "—"]]) {
    const cell = document.createElement("div"); cell.className = "badge-field-cell";
    addText(cell, "badge-field-label", label); addText(cell, "badge-field-value", value); details.append(cell);
  }
  const divider = document.createElement("div"); divider.className = "badge-divider";
  const verification = document.createElement("div"); verification.className = "badge-verification";
  const qrBox = document.createElement("div"); qrBox.className = "badge-qr";
  try {
    const qr = qrcode(0, "M");
    qr.addData(`${window.location.origin}/presence?token=${encodeURIComponent(person.qr_token || "")}`);
    qr.make();
    const qrImage = document.createElement("img"); qrImage.alt = "QR code de vérification"; qrImage.src = qr.createDataURL(4, 0); qrBox.append(qrImage);
  } catch {
    addText(qrBox, "badge-qr-fallback", "QR");
  }
  const verificationText = document.createElement("div"); verificationText.className = "badge-verification-text";
  const active = document.createElement("div"); active.className = "badge-active"; const dot = document.createElement("i"); active.append(dot, document.createTextNode("Carte stagiaire active"));
  addText(verificationText, "badge-scan", "Scannez ce QR code pour consulter la présence et l’historique du stagiaire.");
  addText(verificationText, "badge-code", `ID : ${badgeCode(person)}`);
  verificationText.prepend(active);
  card.append(header, portrait, status, name, course, subtitle, details, divider, verification); verification.append(qrBox, verificationText);
  return card;
}

function showBadge(person) {
  state.activeBadge = person; const preview = $("#badge-preview"); preview.replaceChildren(makeBadge(person)); openModal("badge-modal");
}

function printCards(people) {
  if (!people.length) { showToast("Aucun badge à imprimer."); return; }
  const area = $("#print-area"); area.replaceChildren(...people.map(makeBadge));
  const clear = () => { area.replaceChildren(); window.removeEventListener("afterprint", clear); };
  window.addEventListener("afterprint", clear); window.print(); setTimeout(clear, 3000);
}

async function readImage(file, maxBytes = 1_500_000) {
  if (!file || !file.type.startsWith("image/")) throw new Error("Choisissez un fichier image valide.");
  if (file.size > 12_000_000) throw new Error("Cette image est trop volumineuse.");
  const source = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error("Impossible de lire cette image.")); reader.readAsDataURL(file); });
  const image = await new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = () => reject(new Error("Ce fichier ne peut pas être utilisé comme image.")); img.src = source; });
  const scale = Math.min(1, 720 / Math.max(image.width, image.height)); const canvas = document.createElement("canvas"); canvas.width = Math.max(1, Math.round(image.width * scale)); canvas.height = Math.max(1, Math.round(image.height * scale));
  const context = canvas.getContext("2d"); context.drawImage(image, 0, 0, canvas.width, canvas.height);
  let quality = .88; let result = canvas.toDataURL("image/jpeg", quality);
  while (result.length * .75 > maxBytes && quality > .48) { quality -= .1; result = canvas.toDataURL("image/jpeg", quality); }
  if (result.length * .75 > maxBytes) throw new Error("Cette image est trop volumineuse, choisissez une photo plus légère.");
  return result;
}

function loadSettings() {
  try { const saved = JSON.parse(localStorage.getItem("formacard.settings") || "{}"); state.settings = { institution: saved.institution || defaultSettings.institution, subtitle: saved.subtitle || defaultSettings.subtitle, academicYear: saved.academicYear || defaultSchoolYear, logo: saved.logo || "" }; }
  catch { state.settings = { ...defaultSettings }; }
}

rows.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action]"); if (!button) return;
  const person = state.trainees.find((item) => item.id === Number(button.dataset.id)); if (!person) return;
  if (button.dataset.action === "badge") showBadge(person);
  if (button.dataset.action === "edit") startEdit(person);
  if (button.dataset.action === "delete") {
    if (!window.confirm(`Supprimer le dossier de ${person.nom_complet} ? Cette action est définitive.`)) return;
    try { await api(`/api/stagiaires/${person.id}`, { method: "DELETE" }); await loadTrainees(); showToast("Dossier supprimé."); } catch (error) { showToast(error.message); }
  }
});

$("#add-trainee").addEventListener("click", startCreate); $("#empty-add").addEventListener("click", startCreate);
$("#search").addEventListener("input", (event) => { state.search = event.target.value; render(); });
$("#refresh").addEventListener("click", loadTrainees);
$("#print-all").addEventListener("click", () => printCards(visibleTrainees()));
$("#print-one").addEventListener("click", () => state.activeBadge && printCards([state.activeBadge]));
$("#export-csv").addEventListener("click", () => {
  const data = visibleTrainees(); if (!data.length) { showToast("Aucun stagiaire à exporter."); return; }
  const cell = (value) => `"${String(value || "").replaceAll('"', '""')}"`;
  const lines = [["Matricule", "Nom complet", "Filière", "Établissement", "Qualification", "Groupe", "CEF", "CIN", "Validité", "Date de naissance", "Date d'inscription"], ...data.map((p) => [p.matricule, p.nom_complet, p.filiere, p.etablissement, p.qualification, p.groupe, p.cef, p.cin, p.validite, p.date_naissance, p.date_inscription])].map((line) => line.map(cell).join(";"));
  const blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" }); const link = document.createElement("a"); link.href = URL.createObjectURL(blob); link.download = "liste-stagiaires.csv"; link.click(); URL.revokeObjectURL(link.href);
});

$("#photo-input").addEventListener("change", async (event) => {
  const file = event.target.files[0]; if (!file) return;
  try { state.photo = await readImage(file); $("#photo-name").textContent = file.name; setError($("#form-error")); }
  catch (error) { event.target.value = ""; setError($("#form-error"), error.message); }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault(); setError($("#form-error")); const button = $("#save-trainee"); button.disabled = true; button.textContent = "Enregistrement…";
  const payload = Object.fromEntries(["nom_complet", "filiere", "etablissement", "qualification", "groupe", "cin", "cef", "date_naissance", "date_inscription", "validite"].map((name) => [name, field(name).value.trim()])); payload.photo = state.photo;
  try {
    if (state.editingId) await api(`/api/stagiaires/${state.editingId}`, { method: "PUT", body: JSON.stringify(payload) });
    else await api("/api/stagiaires", { method: "POST", body: JSON.stringify(payload) });
    closeModal("trainee-modal"); await loadTrainees(); showToast(state.editingId ? "Modifications enregistrées." : "Stagiaire inscrit avec succès.");
  } catch (error) { setError($("#form-error"), error.message); }
  finally { button.disabled = false; button.textContent = state.editingId ? "Enregistrer les modifications" : "Enregistrer le stagiaire"; }
});

$("#settings-open").addEventListener("click", () => { const settingsForm = $("#settings-form"); settingsForm.elements.institution.value = state.settings.institution; settingsForm.elements.subtitle.value = state.settings.subtitle; settingsForm.elements.academicYear.value = state.settings.academicYear; $("#logo-name").textContent = state.settings.logo ? "Logo enregistré" : "Aucun logo"; state.logo = state.settings.logo; setError($("#settings-error")); openModal("settings-modal"); });
$("#logo-input").addEventListener("change", async (event) => { const file = event.target.files[0]; if (!file) return; try { state.logo = await readImage(file, 400_000); $("#logo-name").textContent = file.name; setError($("#settings-error")); } catch (error) { setError($("#settings-error"), error.message); } });
$("#settings-form").addEventListener("submit", (event) => { event.preventDefault(); const institution = event.currentTarget.elements.institution.value.trim(); const subtitle = event.currentTarget.elements.subtitle.value.trim(); const academicYear = event.currentTarget.elements.academicYear.value.trim(); if (!institution || !academicYear) { setError($("#settings-error"), "Le nom de l’organisme et l’année de formation sont obligatoires."); return; } state.settings = { institution, subtitle, academicYear, logo: state.logo }; try { localStorage.setItem("formacard.settings", JSON.stringify(state.settings)); closeModal("settings-modal"); showToast("Identité de l’établissement enregistrée."); } catch { setError($("#settings-error"), "Le logo est trop volumineux pour être enregistré sur cet appareil."); } });

document.addEventListener("click", (event) => { const close = event.target.closest("[data-close]"); if (close) closeModal(close.dataset.close); if (event.target.classList.contains("modal-backdrop")) closeModal(event.target.id); });
document.addEventListener("keydown", (event) => { if (event.key === "Escape") document.querySelectorAll(".modal-backdrop:not([hidden])").forEach((modal) => closeModal(modal.id)); });
loadSettings(); loadTrainees();
