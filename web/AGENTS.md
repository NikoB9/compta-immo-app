<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Node.js sur Windows

Sur Windows, utiliser **NVM for Windows depuis une vraie fenêtre PowerShell ou CMD**. Ne pas utiliser `nvm exec` : c’est une commande du NVM Unix, pas la procédure Windows. Depuis `web/`, exécuter `nvm use 24.15.0`; si `node` n’est pas reconnu dans cette fenêtre, ouvrir une nouvelle fenêtre PowerShell/CMD. Avant toute validation, vérifier que `node --version` affiche `v24.15.0` et que `npm --version` répond, puis lancer directement les commandes npm (`npm ci`, `npm run lint -- src`, `npm run build`). Si le terminal de l’agent ne voit toujours pas NVM ou Node, ne pas prétendre que la validation a réussi et ne pas remplacer silencieusement NVM par Docker; exécuter la procédure dans le terminal Windows approprié ou signaler le blocage.
