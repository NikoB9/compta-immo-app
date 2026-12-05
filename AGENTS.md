# Instructions générales du dépôt

## Orchestration

- Pour un changement multi-étape, utiliser pstack (`$poteto-mode`) comme orchestrateur unique; ne pas lancer en parallèle un workflow ECC ou Superpowers.
- Pour Arena, préférer un juge d’un autre fournisseur s’il est disponible. Sinon, un modèle distinct peut faire la revue croisée; l’indiquer comme revue entre modèles du même fournisseur, sans la présenter comme indépendante.

## Vérification de l’interface

- Pour démarrer le serveur de développement ou lancer les vérifications web, utiliser `scripts/web.ps1` et suivre `scripts/README.md`; ne pas recomposer les commandes PowerShell de lancement à la main.
- Pour vérifier une évolution en la pilotant comme un utilisateur, lire et suivre `.agents/skills/verify-compta-immo/SKILL.md`.
- Distinguer une vérification navigateur manuelle d’un test Playwright automatisé. Le dépôt fournit maintenant `web/playwright.config.ts`, le script `npm run test:e2e` et des parcours avec API fictives; ne pas annoncer un essai manuel à partir de ces tests.
- Pour les commandes longues (lint, tests, build), éviter de garder le terminal utilisateur au premier plan. Les exécuter dans un worker PowerShell caché (`Start-Process -WindowStyle Hidden`), écrire des jalons horodatés dans un journal temporaire et un fichier de code de sortie, puis consulter ces fichiers par commandes courtes. Ne pas traiter une interruption de l’interface comme une annulation volontaire de l’utilisateur.
- Dans un worker, ne pas utiliser `$ErrorActionPreference = 'Stop'` autour de commandes npm natives : les avertissements écrits sur stderr peuvent alors arrêter le script. Journaliser les flux, puis contrôler explicitement `$LASTEXITCODE` après chaque commande.

## Node.js sur Windows

- Ce poste utilise **NVM for Windows**, qui est différent du NVM Unix (`nvm-sh`). Lancer NVM for Windows depuis une véritable fenêtre **PowerShell ou CMD**.
- Dans une commande d’agent, démarrer PowerShell avec son profil chargé (`login: true`). Sans le profil, `nvm` peut ne pas être dans le `PATH` même si NVM for Windows est installé. Exemple : `nvm use 24.15.0`, puis vérifier `node --version` (`v24.15.0`) et `npm --version`.
- Si `nvm` reste introuvable avec le profil chargé alors que `NVM_HOME` est défini, ajouter ce dossier au `PATH` de la session (`$env:PATH = "$env:NVM_HOME;$env:PATH"`), puis lancer `nvm use 24.15.0` et vérifier les versions.
- Ne pas utiliser `nvm exec` ni les autres commandes propres au NVM Unix.
- Dans `web/`, sélectionner la version du projet avec `nvm use 24.15.0`. Si `node` n’est pas reconnu dans cette fenêtre, en ouvrir une nouvelle avant de poursuivre.
- Avant toute commande npm, vérifier que `node --version` affiche `v24.15.0` et que `npm --version` répond. Exécuter ensuite directement les commandes npm depuis `web/`.
- Si le terminal d’automatisation ne voit pas NVM/Node ou ne peut pas accéder au service NVM, ne pas annoncer une validation à partir d’une commande silencieuse et ne pas remplacer NVM par Docker sans le signaler. Utiliser le terminal Windows approprié ou expliciter le blocage.
