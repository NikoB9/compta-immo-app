# Instructions générales du dépôt

## Orchestration

- Pour un changement multi-étape, utiliser pstack (`$poteto-mode`) comme orchestrateur unique; ne pas lancer en parallèle un workflow ECC ou Superpowers.
- Pour Arena, préférer un juge d’un autre fournisseur s’il est disponible. Sinon, un modèle distinct peut faire la revue croisée; l’indiquer comme revue entre modèles du même fournisseur, sans la présenter comme indépendante.

## Réutilisation du code

- À chaque fonctionnalité, chercher d’abord ce qui existe déjà (composants, fonctions serveur, calculs du domaine) et l’appeler plutôt que d’en écrire une variante.
- Un motif répété devient un composant ou une fonction générique, et toutes les copies l’appellent, y compris celles qui existaient avant la modification. Une évolution ne doit demander qu’une seule mise à jour.
- Quand la mutualisation change un écran déjà en place, vérifier que son rendu reste celui attendu (Playwright, puis vérification navigateur si besoin).

## Vérification de l’interface

- Pour démarrer le serveur de développement ou lancer les vérifications web, utiliser `scripts/web.ps1` et suivre `scripts/README.md`; ne pas recomposer les commandes PowerShell de lancement à la main.
- Pour vérifier une évolution en la pilotant comme un utilisateur, lire et suivre `.agents/skills/verify-compta-immo/SKILL.md`.
- Distinguer une vérification navigateur manuelle d’un test Playwright automatisé. Le dépôt fournit maintenant `web/playwright.config.ts`, le script `npm run test:e2e` et des parcours avec API fictives; ne pas annoncer un essai manuel à partir de ces tests.
- Pour les commandes longues (lint, tests, build), éviter de garder le terminal utilisateur au premier plan. Les exécuter dans un worker PowerShell caché (`Start-Process -WindowStyle Hidden`), écrire des jalons horodatés dans un journal temporaire et un fichier de code de sortie, puis consulter ces fichiers par commandes courtes. Ne pas traiter une interruption de l’interface comme une annulation volontaire de l’utilisateur.
- Le lancement doit rendre la main avant l’exécution du travail : depuis le shell appelant, lancer `scripts/web.ps1`, conserver son `runId`, puis consulter le statut ou la fin du journal une fois. Ne pas exécuter `nvm use`, npm, `Start-Sleep` ou une boucle d’attente de test dans le terminal utilisateur; le worker sélectionne Node et exécute la tâche en arrière-plan. Éviter les interrogations répétées qui peuvent elles-mêmes immobiliser l’automatisation.
- Dans un worker, ne pas utiliser `$ErrorActionPreference = 'Stop'` autour de commandes npm natives : les avertissements écrits sur stderr peuvent alors arrêter le script. Journaliser les flux, puis contrôler explicitement `$LASTEXITCODE` après chaque commande.

## Node.js sur Windows

- Ce poste utilise **NVM for Windows**, qui est différent du NVM Unix (`nvm-sh`). Lancer NVM for Windows depuis une véritable fenêtre **PowerShell ou CMD**.
- Dans une commande d’agent, démarrer PowerShell avec son profil chargé (`login: true`). Pour les validations du dépôt, ne pas lancer `nvm use` dans le shell appelant : `scripts/web.ps1` l’exécute dans son worker caché, puis vérifie `node --version` (`v24.15.0`) et `npm --version` avant tout npm.
- Si le worker signale que NVM est introuvable alors que `NVM_HOME` est défini, le lanceur ajoute ce dossier à son `PATH`. Consulter `worker-error.log` et le journal avant toute nouvelle tentative; ne pas lancer un second worker concurrent ni basculer vers Docker silencieusement.
- Ne pas utiliser `nvm exec` ni les autres commandes propres au NVM Unix.
- Les validations web passent par les actions de `scripts/web.ps1` depuis la racine du dépôt; ne pas recomposer les commandes npm dans un terminal utilisateur.
- Pour déployer sur le CT 106, vérifier d'abord l'accès SSH direct avec la commande de contrôle documentée, puis utiliser exclusivement `scripts/deploy.ps1 deploy` et suivre `scripts/README.md`. Ne pas exécuter les commandes SSH, Compose ou migrations à la main dans le shell utilisateur; le script suit les journaux et attend le contrôle de santé dans un worker caché.
- Si le terminal d’automatisation ne voit pas NVM/Node ou ne peut pas accéder au service NVM, ne pas annoncer une validation à partir d’une commande silencieuse et ne pas remplacer NVM par Docker sans le signaler. Utiliser le terminal Windows approprié ou expliciter le blocage.
