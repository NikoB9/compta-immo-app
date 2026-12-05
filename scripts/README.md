# Lancer les validations sur Windows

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
