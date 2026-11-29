# Instructions générales du dépôt

## Node.js sur Windows

- Ce poste utilise **NVM for Windows**, qui est différent du NVM Unix (`nvm-sh`). Lancer NVM for Windows depuis une véritable fenêtre **PowerShell ou CMD**.
- Ne pas utiliser `nvm exec` ni les autres commandes propres au NVM Unix.
- Dans `web/`, sélectionner la version du projet avec `nvm use 24.15.0`. Si `node` n’est pas reconnu dans cette fenêtre, en ouvrir une nouvelle avant de poursuivre.
- Avant toute commande npm, vérifier que `node --version` affiche `v24.15.0` et que `npm --version` répond. Exécuter ensuite directement les commandes npm depuis `web/`.
- Si le terminal d’automatisation ne voit pas NVM/Node ou ne peut pas accéder au service NVM, ne pas annoncer une validation à partir d’une commande silencieuse et ne pas remplacer NVM par Docker sans le signaler. Utiliser le terminal Windows approprié ou expliciter le blocage.
