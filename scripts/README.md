# Lancer les validations sur Windows

## Déployer sur le CT 106

Depuis la racine du dépôt, sur PowerShell avec son profil chargé, lance le worker caché :

```powershell
$deploy = .\scripts\deploy.ps1 deploy
$deploy
```

Le lancement rend immédiatement la main avec un `runId`. La tâche distante n'est exécutée qu'après un commit publié sur `main`. Le worker SSH vérifie que le checkout distant est propre et sur `main`, le met à jour avec `git pull --ff-only`, puis appelle `scripts/deploy-host.sh` sur `compta-immo.elf-achernar.ts.net`. Ce dernier reconfirme les préconditions, construit l'image, applique les migrations, redémarre l'application et contrôle l'état `healthy` ainsi que le HTTP `401` local sans identité Access. Il ne supprime ni conteneur de données, ni volume.

Consulte une seule fois l'état et le journal après un délai raisonnable :

```powershell
.\scripts\deploy.ps1 status -RunId $deploy.runId
Get-Content -LiteralPath $deploy.outputPath -Tail 40
```

Le journal complet et `run.json` sont conservés dans `%TEMP%\compta-immo-deploy\<runId>\`. Si l'état est `running`, ne lance pas un autre déploiement. Lis le journal jusqu'au dernier jalon avant toute nouvelle tentative.

Depuis la racine du dépôt, dans PowerShell avec son profil chargé :

```powershell
$run = .\scripts\web.ps1 all
$run
.\scripts\web.ps1 status -RunId $run.runId
```

Le lanceur rend la main dès le démarrage du worker PowerShell caché. `all` exécute le lint, les tests du domaine, Playwright et le build dans cet ordre. Il s’arrête au premier échec. Utiliser `lint`, `e2e` ou `build` à la place de `all` pour lancer une seule étape.

Chaque exécution conserve `run.json`, `output.log` et les erreurs de démarrage éventuelles dans `worker-error.log`, sous `%TEMP%\compta-immo-web\<runId>\`. Le journal horodate les étapes et la commande `status` affiche le code de sortie lorsqu’il est disponible. L’état `interrupted` indique que le processus s’est arrêté avant d’enregistrer son code de sortie. Pour lire les dernières lignes du journal sans attendre :

```powershell
Get-Content -LiteralPath $run.outputPath -Tail 30
```

### Garder PowerShell réactif

Ne lance pas `nvm use`, `npm`, `Start-Sleep` ou une boucle d’attente dans le terminal utilisateur avant ou pendant une validation. Le worker caché exécute lui-même `nvm use 24.15.0`, vérifie Node/npm et journalise chaque étape; le shell appelant ne fait que lancer le worker et recevoir son `runId`. Une exécution synchrone de commandes NVM depuis l’automatisation a déjà immobilisé le shell de façon intermittente. Les journaux montrent que `nvm use` a varié d’environ 2 à 57 secondes dans les workers, tandis qu’un lancement caché a terminé normalement. La cause interne de cette variation n’est pas déterminée.

Après le lancement, conserve le `runId`. Consulte le statut et les dernières lignes une seule fois après un délai raisonnable; si l’état est `running`, ne démarre pas une autre exécution et ne coupe pas PowerShell. Le fichier `output.log` continue à recevoir les jalons sans garder le terminal utilisateur au premier plan. Si le démarrage échoue, lis `worker-error.log` et `output.log` avant d’agir.

Prérequis : NVM for Windows, Node `24.15.0` installé dans NVM et les dépendances npm présentes dans `web/node_modules`. Le worker exécute `nvm use 24.15.0` et vérifie Node et npm. Si NVM est introuvable, vérifier `PATH` et `NVM_HOME`. Les vérifications Playwright nécessitent aussi Chromium installé pour la version présente dans le dépôt. Prévoir une seule exécution à la fois dans un même checkout, car le serveur et le build utilisent les fichiers générés de Next.js.

## Serveur de développement

```powershell
$dev = .\scripts\web.ps1 dev
.\scripts\web.ps1 status -RunId $dev.runId
Get-Content -LiteralPath $dev.outputPath -Tail 30
.\scripts\web.ps1 stop -RunId $dev.runId
```

Lorsque le journal indique que Next.js est prêt, ouvrir [http://127.0.0.1:3000](http://127.0.0.1:3000). La configuration locale de l’application reste nécessaire pour accéder aux données. La commande `stop` vérifie l’identité du worker de développement avant d’arrêter son arbre de processus.

`e2e` utilise Chromium et des réponses API fictives. Pour une revue manuelle de l’interface, indiquer séparément le navigateur, les étapes observées et les conditions d’essai selon le [guide de vérification](../.agents/skills/verify-compta-immo/SKILL.md).

## Revue visuelle du PDF de mandat

Depuis la racine du dépôt, lancer le worker dédié :

```powershell
$review = .\scripts\web.ps1 pdf-review
$review
.\scripts\web.ps1 status -RunId $review.runId
Get-Content -LiteralPath $review.outputPath -Tail 30
```

Le worker appelle `renderMandatePdf` avec un jeu de données entièrement fictif (mandant professionnel et SIRET factice de 14 chiffres, conditions longues, accents français, empreinte SHA-256 et un état de signature signé/en attente). Il n’accède ni à la base de données ni à une API. PDF.js extrait le texte et vérifie les champs requis ainsi qu’une pagination sur au moins deux pages ; Playwright lance Chromium pour produire une image PNG par page.

Les artefacts sont créés dans `%TEMP%\compta-immo-web\pdf-review-<runId>\` : `mandat-fictif.pdf`, `page-01.png` et pages suivantes, `extracted-text.txt` et `review.json`. Ouvrir les PNG pour l’inspection visuelle. Chaque lancement reçoit un identifiant unique ; relancer la commande pour obtenir un nouveau dossier. Le script refuse d’écraser un dossier existant.

Prérequis : le même Node `24.15.0` et `web/node_modules` que les autres commandes, incluant `pdfjs-dist`, `@playwright/test` et le Chromium associé à Playwright. En cas d’absence d’un prérequis, le journal indique le composant à installer.
