# FormaCard — gestion des badges stagiaires

Petite application web en français pour inscrire les stagiaires, conserver leurs dossiers dans une base SQLite et préparer des badges imprimables.

## Démarrer sous Windows

1. Installez Node.js et Python 3 si nécessaire.
2. Ouvrez PowerShell dans le dossier du projet.
3. Lancez :

   ```powershell
   npm run dev
   ```

4. Ouvrez [http://127.0.0.1:8000](http://127.0.0.1:8000) dans votre navigateur.
5. Pour arrêter le serveur, revenez dans PowerShell et appuyez sur `Ctrl+C`.

Le script npm lance Python avec le sélecteur Windows `py -3`. Python crée automatiquement le dossier `data` et le fichier `data/stagiaires.db` au premier démarrage. Aucune dépendance npm ou Python à installer.

## Fonctions

- Inscription, modification et suppression des dossiers stagiaires.
- Matricule généré automatiquement à l’inscription.
- Recherche par nom, filière, groupe, CIN ou matricule.
- Photo sur le dossier et sur le badge, avec réduction automatique de l’image.
- Personnalisation du nom, du sous-titre, du logo et de l’année de formation.
- Aperçu et impression de badges verticaux (85,6 × 121 mm) avec QR code de vérification.
- Ajout de la filière, de l’établissement, du diplôme, du CEF, du groupe et de la date de validité.
- Page individuelle de présence ouverte par le QR code, avec pointage du jour et historique.
- Gestion quotidienne des présents, absents, retards et absences justifiées, avec export CSV.
- Page scanner : les badges lus sont marqués présents ; à la clôture d’un groupe, les badges non lus sont marqués absents automatiquement.
- Export CSV de la liste affichée.

Les dossiers et les photos sont conservés dans SQLite, sur l’ordinateur qui héberge l’application. Le nom et le logo de l’établissement sont enregistrés dans le navigateur utilisé pour l’application. Pour sauvegarder les dossiers, copiez le fichier `data/stagiaires.db` après avoir arrêté le serveur.

Le QR code ouvre la fiche de présence à l’adresse utilisée pour imprimer le badge. Pour le scanner depuis un téléphone, cette adresse doit être accessible depuis le téléphone (par exemple après hébergement du site). `127.0.0.1` n’est accessible que depuis l’ordinateur qui lance l’application.

La page **Scanner de badges** utilise la caméra du navigateur. Autorisez son accès à la caméra. Si elle n’est pas disponible, vous pouvez importer une photo du QR code. Démarrez le pointage avant les scans, puis clôturez-le à la fin pour marquer automatiquement les badges non lus comme absents.

## Fichiers

- `app.py` : serveur HTTP local et API de gestion.
- `static/` : interface, styles et interactions.
- `static/qrcode.js` : générateur QR embarqué (licence MIT dans le même dossier).
- `static/jsQR.js` : lecteur QR embarqué pour la caméra et les images (licence MIT dans le même dossier).
- `data/stagiaires.db` : base de données créée au lancement.
