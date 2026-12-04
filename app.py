from __future__ import annotations

import base64
import binascii
import json
import re
import secrets
import sqlite3
from datetime import date, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit


ROOT = Path(__file__).resolve().parent
STATIC_DIR = ROOT / "static"
DATA_DIR = ROOT / "data"
DB_PATH = DATA_DIR / "stagiaires.db"
MAX_BODY_SIZE = 8 * 1024 * 1024


def connect_db() -> sqlite3.Connection:
    connection = sqlite3.connect(DB_PATH, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


def initialize_db() -> None:
    DATA_DIR.mkdir(exist_ok=True)
    with connect_db() as connection:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS stagiaires (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                matricule TEXT UNIQUE,
                nom_complet TEXT NOT NULL,
                filiere TEXT NOT NULL,
                etablissement TEXT NOT NULL DEFAULT '',
                qualification TEXT NOT NULL DEFAULT '',
                groupe TEXT NOT NULL DEFAULT '',
                cin TEXT NOT NULL DEFAULT '',
                cef TEXT NOT NULL DEFAULT '',
                qr_token TEXT,
                date_naissance TEXT NOT NULL DEFAULT '',
                date_inscription TEXT NOT NULL,
                validite TEXT NOT NULL DEFAULT '',
                photo TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        existing = {row[1] for row in connection.execute("PRAGMA table_info(stagiaires)")}
        for name in ("etablissement", "qualification", "cef", "validite", "qr_token"):
            if name not in existing:
                if name == "qr_token":
                    connection.execute("ALTER TABLE stagiaires ADD COLUMN qr_token TEXT")
                else:
                    connection.execute(f"ALTER TABLE stagiaires ADD COLUMN {name} TEXT NOT NULL DEFAULT ''")
        connection.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_stagiaires_qr_token ON stagiaires(qr_token)")
        for row in connection.execute("SELECT id FROM stagiaires WHERE qr_token IS NULL OR qr_token = ''").fetchall():
            connection.execute("UPDATE stagiaires SET qr_token = ? WHERE id = ?", (secrets.token_urlsafe(24), row["id"]))
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS presences (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                stagiaire_id INTEGER NOT NULL REFERENCES stagiaires(id) ON DELETE CASCADE,
                date_presence TEXT NOT NULL,
                statut TEXT NOT NULL CHECK (statut IN ('present', 'absent', 'late', 'excused')),
                heure_arrivee TEXT NOT NULL DEFAULT '',
                note TEXT NOT NULL DEFAULT '',
                source TEXT NOT NULL DEFAULT 'admin',
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                UNIQUE (stagiaire_id, date_presence)
            )
            """
        )
        connection.execute("CREATE INDEX IF NOT EXISTS ix_presences_date ON presences(date_presence)")
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS sessions_pointage (
                date_presence TEXT NOT NULL,
                groupe TEXT NOT NULL,
                statut TEXT NOT NULL CHECK (statut IN ('open', 'closed')),
                opened_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                closed_at TEXT NOT NULL DEFAULT '',
                PRIMARY KEY (date_presence, groupe)
            )
            """
        )


def normalize_payload(payload: object) -> dict[str, str]:
    if not isinstance(payload, dict):
        raise ValueError("Les données envoyées ne sont pas valides.")

    values: dict[str, str] = {}
    for key, maximum in (
        ("nom_complet", 120),
        ("filiere", 120),
        ("etablissement", 120),
        ("qualification", 120),
        ("groupe", 64),
        ("cin", 32),
        ("cef", 32),
        ("date_naissance", 10),
        ("date_inscription", 10),
        ("validite", 7),
    ):
        value = payload.get(key, "")
        if not isinstance(value, str):
            raise ValueError("Vérifiez les champs du formulaire.")
        value = value.strip()
        if len(value) > maximum:
            raise ValueError(f"Le champ « {key} » est trop long.")
        values[key] = value

    if not values["nom_complet"] or not values["filiere"]:
        raise ValueError("Le nom complet et la filière sont obligatoires.")

    for key in ("date_naissance", "date_inscription"):
        if values[key]:
            try:
                date.fromisoformat(values[key])
            except ValueError as exc:
                raise ValueError("Une date saisie n’est pas valide.") from exc
    if values["validite"]:
        try:
            date.fromisoformat(values["validite"] + "-01")
        except ValueError as exc:
            raise ValueError("La date de validité n’est pas valide.") from exc

    photo = payload.get("photo", "")
    if not isinstance(photo, str):
        raise ValueError("La photo envoyée n’est pas valide.")
    if photo:
        match = re.fullmatch(r"data:image/(?:jpeg|png|webp);base64,([A-Za-z0-9+/]*={0,2})", photo)
        if not match:
            raise ValueError("La photo doit être une image JPG, PNG ou WebP.")
        try:
            decoded = base64.b64decode(match.group(1), validate=True)
        except binascii.Error as exc:
            raise ValueError("Le fichier photo n’est pas valide.") from exc
        if len(decoded) > 1_500_000:
            raise ValueError("La photo est trop volumineuse. Choisissez une image plus légère.")
    values["photo"] = photo
    if not values["date_inscription"]:
        values["date_inscription"] = date.today().isoformat()
    return values


class BadgeHandler(BaseHTTPRequestHandler):
    server_version = "BadgeStagiaires/1.0"

    @staticmethod
    def valid_group(value: object) -> str:
        if not isinstance(value, str):
            raise ValueError("Le groupe sélectionné n’est pas valide.")
        value = value.strip()
        if value in ("*", "__none__"):
            return value
        if not value or len(value) > 64:
            raise ValueError("Le groupe sélectionné n’est pas valide.")
        return value

    @staticmethod
    def group_filter(group: str, alias: str = "s") -> tuple[str, tuple[str, ...]]:
        if group == "*":
            return "", ()
        if group == "__none__":
            return f" AND COALESCE({alias}.groupe, '') = ''", ()
        return f" AND {alias}.groupe = ?", (group,)

    def send_json(self, status: int, data: object) -> None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json(self) -> object:
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError as exc:
            raise ValueError("La taille de la requête est invalide.") from exc
        if size < 1 or size > MAX_BODY_SIZE:
            raise ValueError("La requête est vide ou trop volumineuse.")
        try:
            return json.loads(self.rfile.read(size).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ValueError("Le contenu envoyé n’est pas un JSON valide.") from exc

    @staticmethod
    def row_to_dict(row: sqlite3.Row) -> dict[str, object]:
        return dict(row)

    def do_GET(self) -> None:
        parsed = urlsplit(self.path)
        path = parsed.path
        if path == "/api/verification":
            code = parse_qs(parsed.query).get("code", [""])[0]
            match = re.fullmatch(r"OFPPT-DD-(\d{4})-(\d{4,})", code)
            if not match:
                self.send_json(200, {"active": False})
                return
            with connect_db() as connection:
                row = connection.execute(
                    "SELECT nom_complet, filiere, etablissement, qr_token FROM stagiaires WHERE id = ?",
                    (int(match.group(2)),),
                ).fetchone()
            if row is None:
                self.send_json(200, {"active": False})
            else:
                self.send_json(200, {"active": True, "nom_complet": row["nom_complet"], "filiere": row["filiere"], "etablissement": row["etablissement"], "token": row["qr_token"]})
            return
        if path == "/api/attendance":
            attendance_date = parse_qs(parsed.query).get("date", [date.today().isoformat()])[0]
            try:
                date.fromisoformat(attendance_date)
            except ValueError:
                self.send_json(400, {"error": "La date demandée n’est pas valide."})
                return
            with connect_db() as connection:
                records = connection.execute(
                    "SELECT s.id, s.matricule, s.nom_complet, s.filiere, s.etablissement, s.groupe, s.cef, s.photo, "
                    "p.statut, p.heure_arrivee, p.note "
                    "FROM stagiaires AS s LEFT JOIN presences AS p ON p.stagiaire_id = s.id AND p.date_presence = ? "
                    "ORDER BY s.nom_complet COLLATE NOCASE",
                    (attendance_date,),
                ).fetchall()
            self.send_json(200, {"date": attendance_date, "stagiaires": [self.row_to_dict(row) for row in records]})
            return
        if path == "/api/scan/groups":
            with connect_db() as connection:
                rows = connection.execute("SELECT DISTINCT groupe FROM stagiaires ORDER BY groupe COLLATE NOCASE").fetchall()
            groups = [{"value": row["groupe"] if row["groupe"] else "__none__", "label": row["groupe"] if row["groupe"] else "Sans groupe"} for row in rows]
            self.send_json(200, groups)
            return
        if path == "/api/scan/status":
            params = parse_qs(parsed.query)
            attendance_date = params.get("date", [date.today().isoformat()])[0]
            group = params.get("groupe", ["*"])[0]
            try:
                date.fromisoformat(attendance_date)
                group = self.valid_group(group)
            except ValueError as exc:
                self.send_json(400, {"error": str(exc)})
                return
            with connect_db() as connection:
                if group == "*":
                    total = connection.execute("SELECT COUNT(*) FROM stagiaires").fetchone()[0]
                    session = connection.execute("SELECT statut, opened_at, closed_at FROM sessions_pointage WHERE date_presence = ? AND groupe = ?", (attendance_date, group)).fetchone()
                    counts = connection.execute("SELECT statut, COUNT(*) AS total FROM presences WHERE date_presence = ? GROUP BY statut", (attendance_date,)).fetchall()
                    scanned = connection.execute("SELECT COUNT(*) FROM presences WHERE date_presence = ? AND source = 'qr'", (attendance_date,)).fetchone()[0]
                elif group == "__none__":
                    total = connection.execute("SELECT COUNT(*) FROM stagiaires WHERE COALESCE(groupe, '') = ''").fetchone()[0]
                    session = connection.execute("SELECT statut, opened_at, closed_at FROM sessions_pointage WHERE date_presence = ? AND groupe = ?", (attendance_date, group)).fetchone()
                    counts = connection.execute("SELECT p.statut, COUNT(*) AS total FROM presences p JOIN stagiaires s ON s.id = p.stagiaire_id WHERE p.date_presence = ? AND COALESCE(s.groupe, '') = '' GROUP BY p.statut", (attendance_date,)).fetchall()
                    scanned = connection.execute("SELECT COUNT(*) FROM presences p JOIN stagiaires s ON s.id = p.stagiaire_id WHERE p.date_presence = ? AND p.source = 'qr' AND COALESCE(s.groupe, '') = ''", (attendance_date,)).fetchone()[0]
                else:
                    total = connection.execute("SELECT COUNT(*) FROM stagiaires WHERE groupe = ?", (group,)).fetchone()[0]
                    session = connection.execute("SELECT statut, opened_at, closed_at FROM sessions_pointage WHERE date_presence = ? AND groupe = ?", (attendance_date, group)).fetchone()
                    counts = connection.execute("SELECT p.statut, COUNT(*) AS total FROM presences p JOIN stagiaires s ON s.id = p.stagiaire_id WHERE p.date_presence = ? AND s.groupe = ? GROUP BY p.statut", (attendance_date, group)).fetchall()
                    scanned = connection.execute("SELECT COUNT(*) FROM presences p JOIN stagiaires s ON s.id = p.stagiaire_id WHERE p.date_presence = ? AND p.source = 'qr' AND s.groupe = ?", (attendance_date, group)).fetchone()[0]
                recent_filter, recent_args = self.group_filter(group, "s")
                recent = connection.execute(
                    "SELECT s.nom_complet, s.groupe, p.heure_arrivee FROM presences p JOIN stagiaires s ON s.id = p.stagiaire_id "
                    "WHERE p.date_presence = ? AND p.source = 'qr'" + recent_filter + " ORDER BY p.heure_arrivee DESC LIMIT 10",
                    (attendance_date,) + recent_args,
                ).fetchall()
            self.send_json(200, {"date": attendance_date, "groupe": group, "total": total, "scannes": scanned, "statuts": {row["statut"]: row["total"] for row in counts}, "session": self.row_to_dict(session) if session else None, "derniers_scans": [self.row_to_dict(row) for row in recent]})
            return
        if path == "/api/presence":
            params = parse_qs(parsed.query)
            token = params.get("token", [""])[0]
            attendance_date = params.get("date", [date.today().isoformat()])[0]
            try:
                date.fromisoformat(attendance_date)
            except ValueError:
                self.send_json(400, {"error": "La date demandée n’est pas valide."})
                return
            with connect_db() as connection:
                person = connection.execute(
                    "SELECT id, matricule, nom_complet, filiere, etablissement, qualification, groupe, cef, photo "
                    "FROM stagiaires WHERE qr_token = ?",
                    (token,),
                ).fetchone()
                if person is None:
                    self.send_json(404, {"error": "Ce QR code ne correspond à aucun dossier."})
                    return
                today_record = connection.execute(
                    "SELECT statut, heure_arrivee, note FROM presences WHERE stagiaire_id = ? AND date_presence = ?",
                    (person["id"], attendance_date),
                ).fetchone()
                month = attendance_date[:7]
                totals = connection.execute(
                    "SELECT statut, COUNT(*) AS total FROM presences WHERE stagiaire_id = ? AND substr(date_presence, 1, 7) = ? GROUP BY statut",
                    (person["id"], month),
                ).fetchall()
                history = connection.execute(
                    "SELECT date_presence, statut, heure_arrivee, note FROM presences WHERE stagiaire_id = ? ORDER BY date_presence DESC LIMIT 20",
                    (person["id"],),
                ).fetchall()
                selected_group = person["groupe"] if person["groupe"] else "__none__"
                open_session = connection.execute(
                    "SELECT 1 FROM sessions_pointage WHERE date_presence = ? AND statut = 'open' AND groupe IN (?, '*') "
                    "ORDER BY CASE WHEN groupe = ? THEN 0 ELSE 1 END LIMIT 1",
                    (attendance_date, selected_group, selected_group),
                ).fetchone()
            self.send_json(200, {
                "stagiaire": self.row_to_dict(person),
                "date": attendance_date,
                "presence_du_jour": self.row_to_dict(today_record) if today_record else None,
                "totaux_mois": {row["statut"]: row["total"] for row in totals},
                "historique": [self.row_to_dict(row) for row in history],
                "session_ouverte": bool(open_session),
            })
            return
        if path == "/api/stagiaires":
            with connect_db() as connection:
                rows = connection.execute(
                    "SELECT id, matricule, nom_complet, filiere, etablissement, qualification, groupe, cin, cef, qr_token, date_naissance, date_inscription, validite, photo "
                    "FROM stagiaires ORDER BY id DESC"
                ).fetchall()
            self.send_json(200, [self.row_to_dict(row) for row in rows])
            return
        if path.startswith("/api/"):
            self.send_json(404, {"error": "Cette adresse API n’existe pas."})
            return

        pages = {"/verifier": "verifier.html", "/presence": "presence.html", "/absences": "absences.html", "/scan": "scan.html"}
        relative = "index.html" if path in ("/", "") else pages.get(path, path.lstrip("/"))
        requested = (STATIC_DIR / relative).resolve()
        if STATIC_DIR.resolve() not in requested.parents or not requested.is_file():
            self.send_error(404, "Fichier introuvable")
            return
        content_type = {
            ".html": "text/html; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
            ".svg": "image/svg+xml",
        }.get(requested.suffix, "application/octet-stream")
        body = requested.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self) -> None:
        path = urlsplit(self.path).path
        if path in ("/api/scan/start", "/api/scan/close", "/api/scan"):
            try:
                payload = self.read_json()
                if not isinstance(payload, dict):
                    raise ValueError("Les données envoyées ne sont pas valides.")
                attendance_date = payload.get("date", "")
                if not isinstance(attendance_date, str):
                    raise ValueError("La date du pointage n’est pas valide.")
                date.fromisoformat(attendance_date)
                group = self.valid_group(payload.get("groupe", "*"))

                if path == "/api/scan/start":
                    group_sql, group_args = self.group_filter(group)
                    with connect_db() as connection:
                        total = connection.execute("SELECT COUNT(*) FROM stagiaires s WHERE 1 = 1" + group_sql, group_args).fetchone()[0]
                        if not total:
                            self.send_json(400, {"error": "Aucun stagiaire n’est inscrit dans ce groupe."})
                            return
                        connection.execute(
                            "INSERT INTO sessions_pointage (date_presence, groupe, statut, opened_at, closed_at) VALUES (?, ?, 'open', CURRENT_TIMESTAMP, '') "
                            "ON CONFLICT(date_presence, groupe) DO UPDATE SET statut = 'open', opened_at = CURRENT_TIMESTAMP, closed_at = ''",
                            (attendance_date, group),
                        )
                    self.send_json(200, {"ok": True, "date": attendance_date, "groupe": group, "total": total})
                    return

                if path == "/api/scan/close":
                    group_sql, group_args = self.group_filter(group)
                    with connect_db() as connection:
                        session = connection.execute(
                            "SELECT statut FROM sessions_pointage WHERE date_presence = ? AND groupe = ?",
                            (attendance_date, group),
                        ).fetchone()
                        if session is None or session["statut"] != "open":
                            self.send_json(409, {"error": "Aucun pointage ouvert à clôturer pour cette date et ce groupe."})
                            return
                        connection.execute(
                            "INSERT INTO presences (stagiaire_id, date_presence, statut, heure_arrivee, note, source) "
                            "SELECT s.id, ?, 'absent', '', 'Badge non scanné', 'auto' FROM stagiaires s WHERE 1 = 1" + group_sql + " "
                            "AND NOT EXISTS (SELECT 1 FROM presences p WHERE p.stagiaire_id = s.id AND p.date_presence = ?)",
                            (attendance_date,) + group_args + (attendance_date,),
                        )
                        connection.execute(
                            "UPDATE presences SET statut = 'absent', heure_arrivee = '', "
                            "note = CASE WHEN TRIM(note) = '' THEN 'Badge non scanné' ELSE note END, source = 'auto', updated_at = CURRENT_TIMESTAMP "
                            "WHERE date_presence = ? AND source != 'qr' AND statut != 'excused' "
                            "AND stagiaire_id IN (SELECT s.id FROM stagiaires s WHERE 1 = 1" + group_sql + ")",
                            (attendance_date,) + group_args,
                        )
                        connection.execute(
                            "UPDATE sessions_pointage SET statut = 'closed', closed_at = CURRENT_TIMESTAMP WHERE date_presence = ? AND groupe = ?",
                            (attendance_date, group),
                        )
                        automatic_absences = connection.execute(
                            "SELECT COUNT(*) FROM presences p JOIN stagiaires s ON s.id = p.stagiaire_id WHERE p.date_presence = ? AND p.source = 'auto'" + group_sql,
                            (attendance_date,) + group_args,
                        ).fetchone()[0]
                    self.send_json(200, {"ok": True, "absents_automatiques": automatic_absences})
                    return

                token = payload.get("token", "")
                code = payload.get("code", "")
                if not isinstance(token, str) or not isinstance(code, str) or not (token or code):
                    raise ValueError("Le QR code ne contient pas d’identifiant valide.")
                with connect_db() as connection:
                    session = connection.execute(
                        "SELECT statut FROM sessions_pointage WHERE date_presence = ? AND groupe = ?",
                        (attendance_date, group),
                    ).fetchone()
                    if session is None or session["statut"] != "open":
                        self.send_json(409, {"error": "Démarrez le pointage de ce groupe avant de scanner les badges."})
                        return
                    if token:
                        person = connection.execute(
                            "SELECT id, nom_complet, matricule, filiere, groupe FROM stagiaires WHERE qr_token = ?",
                            (token,),
                        ).fetchone()
                    else:
                        code_match = re.fullmatch(r"OFPPT-DD-(\d{4})-(\d{4,})", code)
                        person = connection.execute(
                            "SELECT id, nom_complet, matricule, filiere, groupe FROM stagiaires WHERE id = ?",
                            (int(code_match.group(2)),),
                        ).fetchone() if code_match else None
                    if person is None:
                        self.send_json(404, {"error": "Ce QR code ne correspond à aucun dossier."})
                        return
                    if group == "__none__" and person["groupe"]:
                        self.send_json(400, {"error": "Ce badge n’appartient pas au groupe sélectionné."})
                        return
                    if group not in ("*", "__none__") and person["groupe"] != group:
                        self.send_json(400, {"error": "Ce badge n’appartient pas au groupe sélectionné."})
                        return
                    previous = connection.execute(
                        "SELECT statut, heure_arrivee, source FROM presences WHERE stagiaire_id = ? AND date_presence = ?",
                        (person["id"], attendance_date),
                    ).fetchone()
                    already_scanned = bool(previous and previous["source"] == "qr")
                    now = datetime.now().astimezone().strftime("%H:%M")
                    connection.execute(
                        "INSERT INTO presences (stagiaire_id, date_presence, statut, heure_arrivee, note, source) VALUES (?, ?, 'present', ?, '', 'qr') "
                        "ON CONFLICT(stagiaire_id, date_presence) DO UPDATE SET "
                        "statut = CASE WHEN presences.statut IN ('absent', 'excused') THEN 'present' ELSE presences.statut END, "
                        "heure_arrivee = CASE WHEN presences.heure_arrivee = '' THEN excluded.heure_arrivee ELSE presences.heure_arrivee END, "
                        "note = CASE WHEN presences.statut IN ('absent', 'excused') THEN '' ELSE presences.note END, "
                        "source = 'qr', updated_at = CURRENT_TIMESTAMP",
                        (person["id"], attendance_date, now),
                    )
                    record = connection.execute(
                        "SELECT statut, heure_arrivee FROM presences WHERE stagiaire_id = ? AND date_presence = ?",
                        (person["id"], attendance_date),
                    ).fetchone()
                self.send_json(200, {"ok": True, "deja_scane": already_scanned, "stagiaire": {"nom_complet": person["nom_complet"], "matricule": person["matricule"], "filiere": person["filiere"], "groupe": person["groupe"]}, **self.row_to_dict(record)})
            except ValueError as exc:
                self.send_json(400, {"error": str(exc) or "Vérifiez les données du pointage."})
            except sqlite3.Error:
                self.send_json(500, {"error": "Impossible d’enregistrer le pointage."})
            return

        if path == "/api/presence":
            try:
                payload = self.read_json()
                if not isinstance(payload, dict):
                    raise ValueError("Les données envoyées ne sont pas valides.")
                token = payload.get("token", "")
                attendance_date = payload.get("date", date.today().isoformat())
                if not isinstance(token, str) or not token or not isinstance(attendance_date, str):
                    raise ValueError("Le QR code ou la date n’est pas valide.")
                date.fromisoformat(attendance_date)
                with connect_db() as connection:
                    person = connection.execute("SELECT id, groupe FROM stagiaires WHERE qr_token = ?", (token,)).fetchone()
                    if person is None:
                        self.send_json(404, {"error": "Ce QR code ne correspond à aucun dossier."})
                        return
                    selected_group = person["groupe"] if person["groupe"] else "__none__"
                    open_session = connection.execute(
                        "SELECT 1 FROM sessions_pointage WHERE date_presence = ? AND statut = 'open' AND groupe IN (?, '*') "
                        "ORDER BY CASE WHEN groupe = ? THEN 0 ELSE 1 END LIMIT 1",
                        (attendance_date, selected_group, selected_group),
                    ).fetchone()
                    if open_session is None:
                        self.send_json(409, {"error": "Le pointage de votre groupe n’est pas encore ouvert."})
                        return
                    now = datetime.now().astimezone().strftime("%H:%M")
                    connection.execute(
                        "INSERT INTO presences (stagiaire_id, date_presence, statut, heure_arrivee, note, source) VALUES (?, ?, 'present', ?, '', 'qr') "
                        "ON CONFLICT(stagiaire_id, date_presence) DO UPDATE SET "
                        "statut = CASE WHEN presences.statut IN ('absent', 'excused') THEN 'present' ELSE presences.statut END, "
                        "heure_arrivee = CASE WHEN presences.heure_arrivee = '' THEN excluded.heure_arrivee ELSE presences.heure_arrivee END, "
                        "note = CASE WHEN presences.statut IN ('absent', 'excused') THEN '' ELSE presences.note END, "
                        "source = 'qr', "
                        "updated_at = CURRENT_TIMESTAMP",
                        (person["id"], attendance_date, now),
                    )
                    record = connection.execute(
                        "SELECT statut, heure_arrivee, note FROM presences WHERE stagiaire_id = ? AND date_presence = ?",
                        (person["id"], attendance_date),
                    ).fetchone()
                self.send_json(200, self.row_to_dict(record))
            except ValueError as exc:
                self.send_json(400, {"error": str(exc)})
            except sqlite3.Error:
                self.send_json(500, {"error": "Impossible d’enregistrer la présence."})
            return

        attendance_match = re.fullmatch(r"/api/attendance/(\d+)", path)
        if attendance_match:
            try:
                payload = self.read_json()
                if not isinstance(payload, dict):
                    raise ValueError("Les données envoyées ne sont pas valides.")
                attendance_date = payload.get("date", "")
                status = payload.get("statut", "")
                note = payload.get("note", "")
                if not isinstance(attendance_date, str) or not isinstance(status, str) or not isinstance(note, str):
                    raise ValueError("Vérifiez la date, le statut et le commentaire.")
                date.fromisoformat(attendance_date)
                if status not in ("present", "absent", "late", "excused"):
                    raise ValueError("Le statut de présence n’est pas valide.")
                note = note.strip()
                if len(note) > 250:
                    raise ValueError("Le commentaire est limité à 250 caractères.")
                arrival = datetime.now().astimezone().strftime("%H:%M") if status in ("present", "late") else ""
                with connect_db() as connection:
                    exists = connection.execute("SELECT id FROM stagiaires WHERE id = ?", (int(attendance_match.group(1)),)).fetchone()
                    if exists is None:
                        self.send_json(404, {"error": "Ce stagiaire n’existe plus."})
                        return
                    connection.execute(
                        "INSERT INTO presences (stagiaire_id, date_presence, statut, heure_arrivee, note, source) VALUES (?, ?, ?, ?, ?, 'admin') "
                        "ON CONFLICT(stagiaire_id, date_presence) DO UPDATE SET statut = excluded.statut, "
                        "heure_arrivee = excluded.heure_arrivee, note = excluded.note, source = 'admin', updated_at = CURRENT_TIMESTAMP",
                        (int(attendance_match.group(1)), attendance_date, status, arrival, note),
                    )
                self.send_json(200, {"ok": True})
            except ValueError as exc:
                self.send_json(400, {"error": str(exc) or "Vérifiez les informations envoyées."})
            except sqlite3.Error:
                self.send_json(500, {"error": "Impossible d’enregistrer ce statut."})
            return

        if path != "/api/stagiaires":
            self.send_json(404, {"error": "Cette adresse API n’existe pas."})
            return
        try:
            values = normalize_payload(self.read_json())
            with connect_db() as connection:
                connection.execute("BEGIN IMMEDIATE")
                cursor = connection.execute(
                    "INSERT INTO stagiaires (matricule, nom_complet, filiere, etablissement, qualification, groupe, cin, cef, qr_token, date_naissance, date_inscription, validite, photo) "
                    "VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    tuple(values[key] for key in ("nom_complet", "filiere", "etablissement", "qualification", "groupe", "cin", "cef"))
                    + (secrets.token_urlsafe(24),)
                    + tuple(values[key] for key in ("date_naissance", "date_inscription", "validite", "photo")),
                )
                trainee_id = cursor.lastrowid
                matricule = f"OFPPT-DD-{date.today().year}-{trainee_id:04d}"
                connection.execute("UPDATE stagiaires SET matricule = ? WHERE id = ?", (matricule, trainee_id))
                row = connection.execute(
                    "SELECT id, matricule, nom_complet, filiere, etablissement, qualification, groupe, cin, cef, qr_token, date_naissance, date_inscription, validite, photo "
                    "FROM stagiaires WHERE id = ?",
                    (trainee_id,),
                ).fetchone()
            self.send_json(201, self.row_to_dict(row))
        except ValueError as exc:
            self.send_json(400, {"error": str(exc)})
        except sqlite3.Error:
            self.send_json(500, {"error": "Impossible d’enregistrer le stagiaire dans la base de données."})

    def do_PUT(self) -> None:
        match = re.fullmatch(r"/api/stagiaires/(\d+)", urlsplit(self.path).path)
        if not match:
            self.send_json(404, {"error": "Cette adresse API n’existe pas."})
            return
        trainee_id = int(match.group(1))
        try:
            values = normalize_payload(self.read_json())
            with connect_db() as connection:
                cursor = connection.execute(
                    "UPDATE stagiaires SET nom_complet = ?, filiere = ?, etablissement = ?, qualification = ?, groupe = ?, cin = ?, cef = ?, date_naissance = ?, date_inscription = ?, validite = ?, photo = ? "
                    "WHERE id = ?",
                    tuple(values[key] for key in ("nom_complet", "filiere", "etablissement", "qualification", "groupe", "cin", "cef", "date_naissance", "date_inscription", "validite", "photo")) + (trainee_id,),
                )
                if cursor.rowcount == 0:
                    self.send_json(404, {"error": "Ce stagiaire n’existe plus."})
                    return
                row = connection.execute(
                    "SELECT id, matricule, nom_complet, filiere, etablissement, qualification, groupe, cin, cef, qr_token, date_naissance, date_inscription, validite, photo "
                    "FROM stagiaires WHERE id = ?",
                    (trainee_id,),
                ).fetchone()
            self.send_json(200, self.row_to_dict(row))
        except ValueError as exc:
            self.send_json(400, {"error": str(exc)})
        except sqlite3.Error:
            self.send_json(500, {"error": "Impossible de mettre à jour le stagiaire."})

    def do_DELETE(self) -> None:
        match = re.fullmatch(r"/api/stagiaires/(\d+)", urlsplit(self.path).path)
        if not match:
            self.send_json(404, {"error": "Cette adresse API n’existe pas."})
            return
        with connect_db() as connection:
            cursor = connection.execute("DELETE FROM stagiaires WHERE id = ?", (int(match.group(1)),))
        if cursor.rowcount == 0:
            self.send_json(404, {"error": "Ce stagiaire n’existe plus."})
            return
        self.send_json(200, {"ok": True})

    def log_message(self, format: str, *args: object) -> None:
        if "?token=" in self.path:
            print(f"[{self.log_date_time_string()}] {self.command} {urlsplit(self.path).path} [token masqué]")
            return
        print(f"[{self.log_date_time_string()}] {format % args}")


def main() -> None:
    initialize_db()
    host, port = "127.0.0.1", 8000
    server = ThreadingHTTPServer((host, port), BadgeHandler)
    print(f"Système de badges prêt : http://{host}:{port}")
    print(f"Base de données : {DB_PATH}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nArrêt du serveur.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
