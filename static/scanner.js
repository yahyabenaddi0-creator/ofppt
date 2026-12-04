const $ = (selector) => document.querySelector(selector);
const state = { date: "", group: "*", session: null, total: 0, scanned: 0, stream: null, frame: 0, busy: false, lastText: "", lastAt: 0, recent: [] };
const video = $("#camera-video");
const canvas = document.createElement("canvas");
const context = canvas.getContext("2d", { willReadFrequently: true });

function localDate() { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`; }
function toast(message) { const element = $("#toast"); element.textContent = message; element.classList.add("visible"); clearTimeout(toast.timer); toast.timer = setTimeout(() => element.classList.remove("visible"), 2800); }
async function api(url, options = {}) { const response = await fetch(url, { ...options, headers: { "Content-Type": "application/json", ...(options.headers || {}) } }); const data = await response.json().catch(() => ({})); if (!response.ok) throw new Error(data.error || "Une erreur est survenue."); return data; }

function setResult(title, detail, kind = "neutral") {
  const result = $("#scan-result"); result.replaceChildren(); result.className = `scan-result scan-result-${kind}`;
  const strong = document.createElement("strong"); strong.textContent = title; const small = document.createElement("small"); small.textContent = detail; result.append(strong, small);
}

function renderRecent(records = state.recent) {
  const list = $("#recent-scans"); list.replaceChildren(); $("#result-counter").textContent = state.scanned;
  if (!records.length) { const empty = document.createElement("span"); empty.className = "result-placeholder"; empty.textContent = "En attente du premier badge…"; list.append(empty); return; }
  for (const person of records.slice(0, 8)) {
    const row = document.createElement("div"); row.className = "recent-scan-row";
    const initials = document.createElement("span"); initials.className = "recent-initials"; initials.textContent = (person.nom_complet || "S").split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toLocaleUpperCase("fr-FR");
    const name = document.createElement("strong"); name.textContent = person.nom_complet;
    const group = document.createElement("small"); group.textContent = person.groupe || "Sans groupe";
    const time = document.createElement("span"); time.className = "recent-time"; time.textContent = person.heure_arrivee || "✓";
    const meta = document.createElement("span"); meta.className = "recent-meta"; meta.append(name, group); row.append(initials, meta, time); list.append(row);
  }
}

async function loadGroups() {
  const groups = await api("/api/scan/groups"); const select = $("#scan-group");
  for (const group of groups) { const option = document.createElement("option"); option.value = group.value; option.textContent = group.label; select.append(option); }
}

async function refreshStatus() {
  state.date = $("#scan-date").value || localDate(); state.group = $("#scan-group").value || "*";
  try {
    const data = await api(`/api/scan/status?date=${encodeURIComponent(state.date)}&groupe=${encodeURIComponent(state.group)}`);
    state.session = data.session; state.total = data.total; state.scanned = data.scannes; state.recent = data.derniers_scans || [];
    const open = data.session?.statut === "open";
    $("#session-title").textContent = open ? "Pointage ouvert" : data.session?.statut === "closed" ? "Pointage clôturé" : "Pointage non démarré";
    $("#session-message").textContent = open ? "Scannez les badges. Chaque lecture marque une présence." : data.session?.statut === "closed" ? `${data.statuts.absent || 0} absence(s) enregistrée(s) automatiquement.` : "Démarrez le pointage pour cette date et ce groupe.";
    $("#scan-count").textContent = `${state.scanned} / ${state.total}`;
    $("#start-session").disabled = open || !state.total; $("#start-session").textContent = data.session?.statut === "closed" ? "Reprendre le pointage" : "Démarrer le pointage";
    $("#close-session").disabled = !open;
    $("#camera-start").disabled = !open || Boolean(state.stream);
    renderRecent();
    if (!open) stopCamera();
  } catch (error) { toast(error.message); }
}

async function startSession() {
  try {
    await api("/api/scan/start", { method: "POST", body: JSON.stringify({ date: $("#scan-date").value, groupe: $("#scan-group").value }) });
    state.recent = []; setResult("Pointage prêt", "Activez la caméra et présentez un badge.", "success"); await refreshStatus(); toast("Pointage démarré.");
  } catch (error) { toast(error.message); }
}

async function closeSession() {
  const groupLabel = $("#scan-group").selectedOptions[0]?.textContent || "ce groupe";
  if (!window.confirm(`Clôturer le pointage de « ${groupLabel} » ? Tous les badges non scannés seront marqués absents.`)) return;
  try {
    const result = await api("/api/scan/close", { method: "POST", body: JSON.stringify({ date: $("#scan-date").value, groupe: $("#scan-group").value }) });
    stopCamera(); await refreshStatus(); setResult("Pointage clôturé", `${result.absents_automatiques} absence(s) détectée(s) automatiquement.`, "warning"); toast("Les absences non scannées ont été enregistrées.");
  } catch (error) { toast(error.message); }
}

function unpackQr(text) {
  try {
    const url = new URL(text);
    const token = url.searchParams.get("token"); const code = url.searchParams.get("code");
    if (token) return { token };
    if (code) return { code };
  } catch { /* Le QR peut contenir un identifiant brut. */ }
  if (/^OFPPT-DD-\d{4}-\d{4,}$/.test(text.trim())) return { code: text.trim() };
  if (/^[A-Za-z0-9_-]{24,}$/.test(text.trim())) return { token: text.trim() };
  return null;
}

async function processQr(text) {
  const identity = unpackQr(text);
  if (!identity) { setResult("QR code non reconnu", "Utilisez un badge stagiaire généré par FormaCard.", "error"); toast("QR code non reconnu."); return; }
  if (state.lastText === text && Date.now() - state.lastAt < 2500) return;
  if (state.busy) return;
  state.busy = true; state.lastText = text; state.lastAt = Date.now();
  try {
    const result = await api("/api/scan", { method: "POST", body: JSON.stringify({ ...identity, date: $("#scan-date").value, groupe: $("#scan-group").value }) });
    setResult(result.deja_scane ? `${result.stagiaire.nom_complet} — déjà présent` : `${result.stagiaire.nom_complet} — présent`, `Matricule ${result.stagiaire.matricule} · ${result.heure_arrivee}`, "success");
    state.recent = [{ nom_complet: result.stagiaire.nom_complet, groupe: result.stagiaire.groupe, heure_arrivee: result.heure_arrivee }, ...state.recent.filter((item) => item.nom_complet !== result.stagiaire.nom_complet)].slice(0, 8);
    await refreshStatus();
  } catch (error) { setResult("Badge non enregistré", error.message, "error"); toast(error.message); }
  finally { setTimeout(() => { state.busy = false; }, 900); }
}

function scanFrame() {
  if (!state.stream) return;
  if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth) {
    canvas.width = video.videoWidth; canvas.height = video.videoHeight; context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const image = context.getImageData(0, 0, canvas.width, canvas.height); const decoded = jsQR(image.data, image.width, image.height, { inversionAttempts: "dontInvert" });
    if (decoded?.data) processQr(decoded.data);
  }
  state.frame = requestAnimationFrame(scanFrame);
}

async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) { $("#camera-hint").textContent = "La caméra n’est pas autorisée à cette adresse. Ouvrez l’application sur localhost ou HTTPS, ou importez une image du QR code."; return; }
  try {
    state.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
    video.srcObject = state.stream; await video.play(); $("#camera-placeholder").hidden = true; $("#scan-frame").hidden = false; $("#camera-start").hidden = true; $("#camera-stop").hidden = false;
    $("#camera-hint").textContent = "Caméra active — placez le QR code dans le cadre."; scanFrame();
  } catch {
    $("#camera-hint").textContent = "Accès caméra refusé ou indisponible. Autorisez la caméra dans le navigateur ou importez une image du badge.";
  }
}

function stopCamera() {
  if (state.frame) cancelAnimationFrame(state.frame); state.frame = 0;
  if (state.stream) state.stream.getTracks().forEach((track) => track.stop()); state.stream = null; video.srcObject = null;
  $("#camera-placeholder").hidden = false; $("#scan-frame").hidden = true; $("#camera-start").hidden = false; $("#camera-stop").hidden = true;
  $("#camera-start").disabled = state.session?.statut !== "open";
}

$("#start-session").addEventListener("click", startSession);
$("#close-session").addEventListener("click", closeSession);
$("#camera-start").addEventListener("click", startCamera);
$("#camera-stop").addEventListener("click", stopCamera);
$("#scan-date").addEventListener("change", () => { state.lastText = ""; stopCamera(); refreshStatus(); });
$("#scan-group").addEventListener("change", () => { state.lastText = ""; stopCamera(); refreshStatus(); });
$("#qr-image").addEventListener("change", async (event) => {
  const file = event.target.files[0]; if (!file) return;
  try {
    let image;
    if (window.createImageBitmap) image = await createImageBitmap(file);
    else image = await new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = reject; img.src = URL.createObjectURL(file); });
    canvas.width = image.width; canvas.height = image.height; context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height); const decoded = jsQR(pixels.data, pixels.width, pixels.height);
    if (decoded?.data) await processQr(decoded.data); else { setResult("QR code introuvable", "Essayez une image plus nette et mieux cadrée.", "error"); toast("Aucun QR code détecté."); }
  } catch { toast("Impossible de lire cette image."); }
  finally { event.target.value = ""; }
});

(async function initialize() {
  $("#scan-date").value = localDate();
  try { await loadGroups(); await refreshStatus(); }
  catch (error) { toast(error.message); }
})();

window.addEventListener("pagehide", stopCamera);
