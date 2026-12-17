# Corrections issues de l'audit du 17 décembre 2026

Objectif : aucune pièce abîmée, un registre annuel exploitable, une page Comptabilité lisible et un serveur qui revient seul à la version précédente quand un déploiement échoue. Point de départ : `89f572e`.

La sauvegarde du conteneur par Proxmox est déjà en place et reste hors de ce plan. La copie de la comptabilité part vers OneDrive.

## Lots

Les lots A, B et D n'écrivent pas dans les mêmes fichiers et avancent en parallèle. C suit B, car les deux modifient la page Comptabilité.

### A. Pièces et serveur

- [ ] Accepter réellement 25 Mio : limite du proxy Next relevée, corps incomplet refusé.
- [ ] Signaler dans Administration les pièces enregistrées dont la taille correspond à une coupure à 10 Mo.
- [ ] Restaurer une archive qui contient des signatures de profil ; le test CI en contient une.
- [ ] Export ZIP d'un chantier pour un invité, téléchargement d'un mandat au nom accentué.
- [ ] Contrôle de santé qui vérifie la base, le dossier des pièces et l'antivirus ; code d'erreur dans les journaux, sans donnée personnelle.
- [ ] Déploiement : sauvegarde avant migration, image précédente conservée, retour automatique si le contrôle échoue.
- [ ] Mémoire : limites par service, antivirus arrêté pendant la construction, rechargement simultané désactivé. Journaux Docker limités en taille.

Preuve : un PDF de 15 Mio relu octet pour octet, un envoi tronqué refusé, `test-restore.sh` vert, un déploiement en échec simulé qui remet l'ancienne image.

### B. Comptabilité et recherche

- [x] Avertir avant d'enregistrer une facture déjà présente (même fichier, ou même fournisseur, numéro et total) et avant un paiement qui ressemble à une dépense saisie à la main. L'utilisateur peut confirmer.
- [x] Totaux de l'année : recettes, dépenses, solde, détail par catégorie, écritures à vérifier. Les écritures exclues n'y comptent pas.
- [x] Filtre par bien et colonne « Bien ».
- [x] Export lisible en français, en euros, séparé de la sauvegarde réimportable. Un libellé commençant par `-` ne bloque plus rien.
- [x] Payeur visible dans le registre et l'export.
- [x] Recherche sur tout l'espace par défaut, par début de mot, sans accent, ou par montant seul ; les liens ouvrent la bonne année et le bon chantier.

### C. Page Comptabilité

- [x] Onglets Écritures, Factures et Réglages ; onglet, année et bien conservés dans l'adresse.
- [x] Une action principale par ligne, le reste replié ; lignes en fiches sur téléphone.

Preuve : avec 7 factures et 15 écritures, aucune table ne déborde à 390 px et l'onglet ouvert tient en moins de la moitié de la hauteur mesurée avant (8,9 écrans à 1300 px).

### D. Copie vers OneDrive

- [ ] Connexion par code depuis Administration, réservée au propriétaire. Accès limité au dossier de l'application dans OneDrive. Jeton chiffré avec `SETTINGS_ENCRYPTION_KEY`.
- [ ] Copie à sens unique des pièces et d'un registre par année. Manuelle par défaut, quotidienne au choix. Aucune suppression n'est répercutée et un fichier déjà copié n'est pas renvoyé.

Preuve : parcours complet contre un faux service Microsoft. L'essai avec un vrai compte attend l'identifiant d'application du propriétaire.

## Livraison

Chaque lot passe les tests du domaine, `tsc`, ESLint, Playwright et un essai sur l'application construite avec PostgreSQL et des données fictives. Publication et déploiement attendent l'accord du propriétaire.
