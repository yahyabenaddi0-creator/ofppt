const $ = (selector) => document.querySelector(selector);
const rows = $("#attendance-rows");
const state = { date: "", people: [], search: "" };
const statusOptions = [["", "À renseigner"], ["present", "Présent"], ["absent", "Absent"], ["late", "En retard"], ["excused", "Absence justifiée"]];

function localDate() { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`; }
function statusName(value) { return ({ present: "Présent", absent: "Absent", late: "En retard", excused: "Absence justifiée" })[value] || "À renseigner"; }
function toast(message) { const element = $("#toast"); element.textContent = message; element.classList.add("visible"); clearTimeout(toast.timer); toast.timer = setTimeout(() => element.classList.remove("visible"), 2600); }
async function api(url, options = {}) { const response = await fetch(url, { ...options, headers: { "Content-Type": "application/json", ...(options.headers || {}) } }); const data = await response.json().catch(() => ({})); if (!response.ok) throw new Error(data.error || "Une erreur est survenue."); return data; }
function makeAvatar(person) {
  if (person.photo) { const image = document.createElement("img"); image.className = "admin-avatar"; image.src = person.photo; image.alt = ""; return image; }
  const initial = document.createElement("span"); initial.className = "admin-avatar"; initial.textContent = (person.nom_complet || "S").split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toLocaleUpperCase("fr-FR"); return initial;
}
function filteredPeople() {
  const query = state.search.trim().toLocaleLowerCase("fr-FR");
  if (!query) return state.people;
  return state.people.filter((person) => [person.nom_complet, person.matricule, person.groupe, person.filiere, person.cef].some((value) => String(value || "").toLocaleLowerCase("fr-FR").includes(query)));
}
function render() {
  const present = state.people.filter((person) => person.statut === "present").length;
  const absent = state.people.filter((person) => ["absent", "excused"].includes(person.statut)).length;
  const late = state.people.filter((person) => person.statut === "late").length;
  $("#count-total").textContent = state.people.length; $("#count-present").textContent = present; $("#count-absent").textContent = absent;
  $("#count-late").textContent = late; $("#count-unmarked").textContent = state.people.length - present - absent - late;
  const people = filteredPeople(); rows.replaceChildren();
  $("#record-count").textContent = `${people.length} ${people.length === 1 ? "stagiaire" : "stagiaires"}`;
  for (const person of people) {
    const row = document.createElement("tr");
    const nameCell = document.createElement("td"); const nameWrap = document.createElement("div"); nameWrap.className = "admin-person"; nameWrap.append(makeAvatar(person));
    const nameText = document.createElement("div"); const name = document.createElement("strong"); name.textContent = person.nom_complet; const course = document.createElement("small"); course.textContent = person.filiere; nameText.append(name, course); nameWrap.append(nameText); nameCell.append(nameWrap);
    const codeCell = document.createElement("td"); const code = document.createElement("strong"); code.className = "admin-code"; code.textContent = person.matricule || "—"; const group = document.createElement("small"); group.className = "admin-group"; group.textContent = person.groupe || "Groupe non renseigné"; codeCell.append(code, group);
    const statusCell = document.createElement("td"); const select = document.createElement("select"); select.className = `status-select status-${person.statut || "empty"}`; select.dataset.id = person.id;
    for (const [value, label] of statusOptions) { const option = document.createElement("option"); option.value = value; option.textContent = label; option.selected = value === (person.statut || ""); select.append(option); }
    select.addEventListener("change", () => { select.className = `status-select status-${select.value || "empty"}`; row.querySelector(".save-status").disabled = !select.value; }); statusCell.append(select);
    const noteCell = document.createElement("td"); const noteInput = document.createElement("input"); noteInput.className = "note-input"; noteInput.maxLength = 250; noteInput.placeholder = person.heure_arrivee ? `Arrivée : ${person.heure_arrivee}` : "Motif / commentaire"; noteInput.value = person.note || ""; noteCell.append(noteInput);
    const actionCell = document.createElement("td"); const save = document.createElement("button"); save.className = "admin-button save-status"; save.textContent = "Enregistrer"; save.disabled = !person.statut; save.addEventListener("click", async () => {
      save.disabled = true; save.textContent = "…";
      try { await api(`/api/attendance/${person.id}`, { method: "POST", body: JSON.stringify({ date: state.date, statut: select.value, note: noteInput.value }) }); await load(); toast("Statut de présence enregistré."); }
      catch (error) { save.disabled = false; save.textContent = "Enregistrer"; toast(error.message); }
    }); actionCell.append(save);
    row.append(nameCell, codeCell, statusCell, noteCell, actionCell); rows.append(row);
  }
  const empty = $("#admin-empty"); empty.hidden = people.length > 0;
  if (!state.people.length) { $("#empty-title").textContent = "Aucun stagiaire inscrit"; $("#empty-message").textContent = "Les dossiers apparaîtront ici après leur inscription."; }
  else if (!people.length) { $("#empty-title").textContent = "Aucun résultat"; $("#empty-message").textContent = "Modifiez votre recherche pour retrouver un stagiaire."; }
}
async function load() {
  state.date = $("#date-filter").value || localDate();
  try { const data = await api(`/api/attendance?date=${encodeURIComponent(state.date)}`); state.people = data.stagiaires; render(); }
  catch (error) { toast(error.message); }
}

$("#date-filter").value = localDate(); $("#date-filter").addEventListener("change", load); $("#refresh").addEventListener("click", load);
$("#search").addEventListener("input", (event) => { state.search = event.target.value; render(); });
$("#export-attendance").addEventListener("click", () => {
  const rows = [["Matricule", "Stagiaire", "Filière", "Groupe", "Date", "Statut", "Heure d’arrivée", "Commentaire"], ...state.people.map((person) => [person.matricule, person.nom_complet, person.filiere, person.groupe, state.date, statusName(person.statut), person.heure_arrivee, person.note])];
  const csv = rows.map((line) => line.map((value) => `"${String(value || "").replaceAll('"', '""')}"`).join(";")).join("\r\n");
  const link = document.createElement("a"); link.href = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" })); link.download = `presences-${state.date}.csv`; link.click(); URL.revokeObjectURL(link.href);
});
load();
