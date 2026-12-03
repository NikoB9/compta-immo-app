# Instructions générales du dépôt

## Orchestration

- Pour un changement multi-étape, utiliser pstack (`$poteto-mode`) comme orchestrateur unique; ne pas lancer en parallèle un workflow ECC ou Superpowers.
- Pour Arena, préférer un juge d’un autre fournisseur s’il est disponible. Sinon, un modèle distinct peut faire la revue croisée; l’indiquer comme revue entre modèles du même fournisseur, sans la présenter comme indépendante.

## Vérification de l’interface

- Pour vérifier une évolution en la pilotant comme un utilisateur, lire et suivre `.agents/skills/verify-compta-immo/SKILL.md`.
- Distinguer une vérification navigateur manuelle d’un test Playwright automatisé. Le dépôt ne fournit pas encore de configuration Playwright ni de parcours e2e dédiés; ne pas annoncer un test e2e réussi sans cette infrastructure.

## Node.js sur Windows

- Ce poste utilise **NVM for Windows**, qui est différent du NVM Unix (`nvm-sh`). Lancer NVM for Windows depuis une véritable fenêtre **PowerShell ou CMD**.
- Dans une commande d’agent, démarrer PowerShell avec son profil chargé (`login: true`). Sans le profil, `nvm` peut ne pas être dans le `PATH` même si NVM for Windows est installé. Exemple : `nvm use 24.15.0`, puis vérifier `node --version` (`v24.15.0`) et `npm --version`.
- Ne pas utiliser `nvm exec` ni les autres commandes propres au NVM Unix.
- Dans `web/`, sélectionner la version du projet avec `nvm use 24.15.0`. Si `node` n’est pas reconnu dans cette fenêtre, en ouvrir une nouvelle avant de poursuivre.
- Avant toute commande npm, vérifier que `node --version` affiche `v24.15.0` et que `npm --version` répond. Exécuter ensuite directement les commandes npm depuis `web/`.
- Si le terminal d’automatisation ne voit pas NVM/Node ou ne peut pas accéder au service NVM, ne pas annoncer une validation à partir d’une commande silencieuse et ne pas remplacer NVM par Docker sans le signaler. Utiliser le terminal Windows approprié ou expliciter le blocage.
