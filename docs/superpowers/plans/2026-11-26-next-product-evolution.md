# Plan d’évolution — mandats, factures et recherche documentaire

**Statut :** les tranches 1 et 2, le classement annuel, le flux facture/paiement, la recherche globale, la navigation commune, l’édition/archivage logique des biens, l’OCR comptable local et les remboursements fournisseurs liés à la comptabilité sont implémentés. Le commit `48d8721` et les migrations `0015` à `0023` sont déployés sur le CT 106 le 2026-12-02; le service a été vérifié `healthy`. Le tableau de bord affiche les factures restant dues, les extractions OCR à revoir, les mandats incomplets en signatures et les soldes opérationnels des chantiers. Les remboursements historiques peuvent être associés à une facture du chantier et rapprochés au registre sous contrôle du montant déjà payé. La passe automatisée mobile couvre maintenant neuf scénarios Chromium à 320 × 740 px, avec des audits axe de la comptabilité, de la recherche, du profil, des biens, de la revue OCR et du mandat. Les contrôles manuels du zoom à 400 %, du lecteur d’écran et de l’impression restent à faire. Restent partiels : rapprochement des avoirs non remboursés, mapping fiscal, revue des données historiques et recettes métier sur données réelles.
**Base examinée pour cette itération :** `main` au commit `722a153`.

**Mise à jour au 2026-12-07 :** le commit `ca77bed` est déployé sur le CT 106; les migrations `0001` à `0023` étaient déjà appliquées, le conteneur applicatif est `healthy` et l’URL locale retourne `401` sans identité Cloudflare Access. La revue mobile automatisée couvre neuf scénarios; clavier, vrai zoom navigateur à 400 %, lecteur d’écran et impression restent des validations manuelles.

## Objectif

Faire des biens, factures et chantiers une chaîne cohérente : les informations déjà connues préremplissent les mandats, une facture est saisie une fois et retrouvée dans les vues comptables et chantier appropriées, et la recherche retrouve aussi son texte OCRisé. Les données proposées par OCR restent à vérifier et aucune catégorie ni déductibilité fiscale n’est confirmée automatiquement.

## État existant à conserver

- La fiche de compte possède un nom affiché et un e-mail vérifié par Cloudflare Access; l’espace possède un nom. Les adresses et lots se gèrent après la configuration initiale.
- La comptabilité annuelle permet les écritures manuelles, les pièces jointes et l’import/export CSV.
- Le chantier a ses factures, son OCR local de PDF et images, ses lignes éditables/revisables, ses paiements et son rapprochement de débours.
- Une recherche limitée au chantier couvre le fournisseur, la référence et les descriptions des lignes OCRisées, avec filtres de montant.
- Les mandats ont brouillon, signature liée au compte, verrouillage à la première signature et PDF versionné. Les signatures déjà enregistrées doivent rester vérifiables.

## Écarts constatés

1. Le formulaire de mandat ne contient pas de SIRET ni d’indication structurée sur le statut professionnel. L’adresse du chantier, les noms, e-mails et adresses des parties sont saisis à nouveau sans préremplissage depuis le chantier, le compte ou un profil.
2. Le formulaire imprimé dans le navigateur et le PDF serveur sont rudimentaires : présentation linéaire, typographie et pagination limitées, coupures de paragraphes et blocs de signature peu soignés.
3. Une facture ajoutée au chantier est stockée dans `supplier_invoice`; une écriture du registre annuel est stockée séparément dans `financial_entry`. Le champ facultatif `supplier_invoice.entry_id` n’est pas renseigné par la création de facture. Le téléversement en comptabilité attache un document à une écriture déjà créée; il ne crée pas une facture comptable ni son OCR.
4. La première recherche globale interroge maintenant `recognized_text`, les lignes OCR, les champs de facture, le nom du fichier, le bien/lot/chantier et les écritures. Une recette sur données OCR réelles reste nécessaire.
5. Les biens peuvent être ajoutés, mais pas encore modifiés ni archivés depuis l’interface. La création d’espaces de travail supplémentaires manque aussi, si plusieurs espaces par propriétaire sont nécessaires.
6. Le plan d’architecture contient encore des états antérieurs au déploiement et à la gestion des biens; il faut le synchroniser avec les capacités réellement livrées.
7. Le schéma a déjà `app.category`, `app.tax_profile` et des états de revue pour les écritures, mais l’interface ne propose ni classement par catégorie, ni profil fiscal par bien/lot/année, ni transition de revue. Le formulaire comptable ne montre pas le statut de revue et les écritures sont enregistrées en `needs_review`.
8. Les pages métier renvoient vers l’accueil sans navigation commune ni sélection d’espace partagée; l’accueil reste une page générique indiquant que l’espace est « en construction ». Les erreurs serveur sont parfois ramenées à un message générique sans référence de diagnostic.
9. La suppression d’une écriture comptable est déclenchée directement depuis la ligne. L’historique financier doit être protégé contre les suppressions accidentelles.

## Contraintes fixes

- Une facture et son justificatif doivent rester une seule pièce métier, avec un lien stable vers son écriture comptable et, si applicable, son chantier.
- Un ajout depuis l’un ou l’autre écran ne doit jamais créer de doublon. Les mises à jour doivent apparaître dans les deux vues.
- OCR, fournisseur, lignes, catégories, dates et montants extraits sont des propositions révisables. Aucun code ne décide seul de l’éligibilité fiscale.
- Les pièces, OCR et résultats de recherche restent privés, limités à l’espace et au chantier auxquels l’utilisateur a accès, et servis sans cache partagé.
- Un mandat signé conserve exactement son contenu et son empreinte. Les changements de formulaire ou de modèle ne réécrivent pas les anciens mandats.
- Les informations d’identité et de l’entreprise sont modifiables par l’utilisateur; l’e-mail de connexion reste celui vérifié par Access.

## Tranche 1 — profil et préremplissage du mandat

### Capacités

- Créer un profil réutilisable attaché au compte : nom affiché, e-mail vérifié, adresse de correspondance, statut particulier/professionnel, raison sociale et SIRET lorsque pertinent.
- Depuis un chantier, charger l’adresse du bien lié et proposer cette adresse comme adresse du chantier. Préremplir les champs des parties à partir du compte et des profils enregistrés; toute valeur reste modifiable avant la création du brouillon.
- Ajouter au mandat le SIRET de la partie professionnelle avec validation de format et indication lisible. Les données copiées dans un mandat deviennent un instantané modifiable tant que le brouillon n’a pas été signé.

### Critères d’acceptation

- Un propriétaire ayant renseigné son profil voit les données connues proposées dans le formulaire; une donnée absente peut être saisie et enregistrée au profil.
- L’adresse de chantier correspond par défaut au bien du chantier sélectionné, sans être une valeur figée.
- Le SIRET apparaît dans le brouillon et le PDF pour la partie déclarée professionnelle; sa modification après signature est impossible.
- Un invité ne peut ni lire ni modifier le profil propriétaire.

## Tranche 2 — modèle de mandat et rendu imprimable

### Capacités

- Remplacer le PDF texte minimal par un rendu A4 structuré : parties et identifiants, chantier, plafond, achats autorisés, conditions, période, signatures, pagination et pied de page avec version/empreinte.
- Utiliser un moteur de génération et une police qui gèrent correctement les accents, retours de ligne, listes et paragraphes longs. Garder le PDF serveur comme document de référence; faire pointer l’impression navigateur vers le même rendu.
- Incrémenter la version du modèle. Ne pas modifier le PDF ou les données des mandats déjà signés; vérifier le nouveau contenu avec le modèle de référence disponible.

**Avancement :** le générateur produit maintenant un PDF A4 structuré en `mandat-debours-v1.1` pour le schéma de mandat version 2. Les mandats version 1 restent servis par leur rendu `mandat-debours-v1.0`; le bouton d’impression ouvre le même PDF serveur versionné. Un jeu de données fictif est maintenant généré, rendu page par page par PDF.js dans Chromium, vérifié pour ses champs/pagination puis inspecté visuellement : aucun texte coupé ou chevauchement n’a été observé. La comparaison manuelle entre téléchargement et impression navigateur reste à faire.

### Critères d’acceptation

- Le PDF s’imprime en A4, conserve les accents et n’a ni texte coupé ni champs séparés de leur valeur; les mandats longs passent proprement sur plusieurs pages. Le rendu serveur avec un mandat fictif a été contrôlé en deux pages; l’impression navigateur et les cas réels restent à vérifier.
- Les deux parties, le SIRET professionnel lorsqu’applicable, l’adresse complète du chantier, les conditions, les dates, les signatures et l’empreinte sont présents.
- Le PDF téléchargé et l’option imprimer/enregistrer produisent le même contenu versionné.

## Tranche 3 — facture unique reliée au registre annuel et au chantier

### Capacités

- Proposer une création de facture depuis la comptabilité et depuis un chantier, avec un seul dossier de facture, un justificatif, des champs OCR et une écriture comptable liée.
- À l’ajout, enregistrer le total de facture dans le dossier du chantier et l’afficher en comptabilité comme facture en attente de règlement. Les dépenses annuelles payées sont générées à partir des paiements réels, datés et liés à cette facture.
- Depuis la comptabilité, permettre de rattacher la facture à un chantier, sans recopier ni remplacer la même pièce.
- Montrer le même statut de contrôle, la même référence, le même montant et des liens vers la facture dans les deux vues. Les catégories comptables et toute qualification fiscale nécessitent validation humaine.
- À la clôture du chantier, présenter le total des factures, des paiements, des remboursements et du solde restant sans créer une seconde écriture annuelle pour le total du chantier.
- Gérer les imports, réessais réseau et mises à jour de façon idempotente; protéger les écritures existantes et les factures avec paiements partiels.

### Critères d’acceptation

- Ajouter une facture au chantier crée une seule facture en attente, visible dans les vues chantier et comptabilité, sans l’inclure par erreur dans les dépenses payées de l’année.
- Chaque acompte ou paiement réel crée une dépense liée, datée du paiement et affectée à l’année correspondante; des paiements partiels répartis sur plusieurs années ne sont pas regroupés à la date de clôture du chantier.
- Le récapitulatif de clôture du chantier montre le total engagé et payé, mais ne duplique pas les dépenses déjà portées au registre annuel.
- Ajouter une facture depuis la comptabilité permet de l’associer à un chantier; le document, l’OCR et les modifications restent communs.
- Réessayer la même opération ou rafraîchir l’écran ne crée ni doublon de facture ni doublon comptable.
- Les lignes sont créées en « à vérifier » et la catégorie reste à attribuer/confirmer; aucun statut fiscal n’est attribué par OCR.
- Les remboursements, avoirs et paiements partiels ne doublent pas le montant de la facture dans le registre.

### Règle métier retenue pour le périmètre actuel

Pour la location nue relevant du régime réel des revenus fonciers, le BOFiP rattache en principe les dépenses à l’année où elles sont effectivement acquittées, quelle que soit la date de facture, d’échéance ou d’exécution des travaux. Les acomptes de travaux suivent l’année de leur versement, même si les travaux ont lieu plus tard. Ainsi, le total du chantier reste une synthèse à sa clôture; le registre annuel suit les paiements à leurs dates. Cette règle ne confirme pas à elle seule qu’une dépense est fiscalement déductible : sa nature et les autres conditions restent à vérifier. Pour les paiements effectués par un mandataire, le parcours devra conserver la preuve du paiement, l’origine des fonds et le rapprochement du mandat; le cas concret devra être confirmé avec le conseil comptable du propriétaire.

## Tranche 4 — classement annuel et validation humaine

### Capacités

- Exposer le profil fiscal déjà prévu par le schéma pour chaque bien/lot et année : type de location, régime et état brouillon/à vérifier/confirmé. Garder les profils datés afin qu’un changement de régime ne réécrive pas les années passées.
- Donner à chaque écriture une catégorie de recette/dépense et un état de revue visible. Permettre au propriétaire de confirmer, corriger ou exclure une écriture, avec date, acteur et journal d’audit.
- Définir avec le propriétaire/conseil la liste des catégories et leur correspondance éventuelle aux lignes des formulaires fiscaux; versionner le mapping par année. Ne pas générer d’export fiscal qualifié avant validation de ce mapping.
- Les imports CSV, factures OCR et paiements automatiques arrivent en brouillon/à vérifier. Une facture payée n’est pas automatiquement une charge déductible.

**Avancement :** l’interface permet maintenant de créer des catégories de classement personnalisées, de les affecter aux écritures et d’enregistrer les états « à vérifier », « confirmée » ou « exclue » avec un événement d’audit. Une confirmation exige une catégorie active du bon type. Le profil fiscal annuel par bien/lot est également modifiable et confirmable avec audit. Le mapping des catégories vers les formulaires fiscaux reste à valider et n’est pas livré.

### Avancement du flux facture/paiement (partiel)

- La comptabilité permet d’ajouter une facture avec son justificatif, son bien/lot et un chantier facultatif. Le même document est ajouté aux documents du chantier et la facture apparaît dans les deux vues.
- Une facture seule reste un engagement en attente : aucun montant n’entre dans les dépenses annuelles avant un paiement réel.
- Chaque paiement enregistré, depuis la comptabilité ou depuis le chantier, crée une `invoice_payment` canonique et une seule écriture de dépense datée du paiement, à vérifier et liée au justificatif. Le mouvement du chantier pointe vers le même paiement pour éviter le double comptage; les mouvements historiques non liés restent pris en compte.
- La comptabilité affiche le total, le payé, le restant dû, les informations de bien/chantier et permet les paiements partiels, le choix du payeur et une catégorie facultative. La qualification fiscale reste manuelle.
- Le formulaire chantier exige maintenant une facture pour un nouveau paiement fournisseur et ne propose le lien facture que pour ce type de mouvement; cela empêche qu’un remboursement, une avance ou une restitution soit comptabilisé par erreur comme paiement de facture.
- L’API et les formulaires de paiement comptable et chantier portent maintenant une clé de reprise persistée dans l’onglet, et l’empreinte SHA-256 du contenu empêche de réutiliser cette clé pour des données différentes. La contrainte unique en base protège aussi les appels concurrents. Une reprise renvoie le paiement et l’écriture existants sans recréer le mouvement de chantier.
- La création d’une facture depuis la comptabilité ou un chantier applique le même principe : l’onglet garde la clé et le contenu réessayé doit correspondre à la facture existante. La migration `0021` ajoute la clé, l’empreinte de la demande et l’acteur créateur à la facture; les documents déjà créés sont renvoyés lors d’une reprise comptable.
- Depuis la comptabilité, la sélection du PDF lance la même extraction locale PDF.js/Tesseract que le chantier. Les champs sont préremplis comme suggestions éditables, les lignes sont inspectables avant et après l’ajout et peuvent être corrigées/confirmées avec audit. Le texte OCR et les propositions restent en revue et alimentent la recherche même sans chantier.
- Restent à faire avant de déclarer la tranche achevée : cohérence des remboursements/avoirs, revue des données historiques non rattachées et recette sur base migrée.

### Critères d’acceptation

- Le registre affiche la catégorie et le statut de revue; les écritures sont filtrables par état et catégorie.
- Une écriture importée ou issue d’une facture ne peut entrer dans un export fiscal qu’après une revue explicite et une catégorie confirmée.
- Les actions de confirmation, exclusion et correction sont auditées et soumises aux règles d’accès du propriétaire.
- Le changement de profil fiscal pour une nouvelle année ne modifie pas les profils historiques.
- Aucun mapping vers formulaire n’est livré sans validation de sa version annuelle et des catégories correspondantes.

## Tranche 5 — recherche globale dans les factures et leur OCR

**Avancement partiel :** une page `/recherche` et l’API privée `/api/search` recherchent dans l’espace du propriétaire ou dans un chantier accessible à un invité. La recherche couvre les fournisseurs, références, textes OCR, lignes reconnues, pièces jointes, biens/lots/chantiers et descriptions d’écritures; filtres de date et de montant, extrait de texte et ouverture du document sont fournis. La migration `0018` ajoute les index plein texte français sur l’OCR et les descriptions d’écritures. Les factures comptables peuvent maintenant lancer leur extraction OCR locale sans chantier; la recette sur migration et factures OCR réelles reste à faire.

### Capacités

- Étendre la recherche à l’espace sélectionné, avec accès aux écritures, factures comptables, factures chantier et lignes OCRisées.
- Rechercher dans `recognized_text` intégral, fournisseur, numéro, descriptions/lignes, adresse, lot, chantier et montant/date. Ajouter des index PostgreSQL adaptés et sélectionner la dernière extraction utilisable d’un document.
- Présenter des résultats navigables : extrait correspondant, statut OCR/relecture, pièce PDF ouvrable, bien/lot/chantier, montant et liens vers les deux vues concernées.
- Conserver le périmètre RLS pour chaque résultat; ne pas révéler l’existence ni le texte d’un document d’un autre espace ou d’un chantier non partagé.

### Critères d’acceptation

- Une recherche d’un terme visible uniquement dans le corps OCRisé d’un PDF retrouve cette facture et son extrait.
- Les résultats couvrent les documents attachés depuis la comptabilité et ceux ajoutés au chantier; les filtres ne changent pas les totaux de rapprochement du chantier.
- L’ouverture d’un résultat revérifie l’autorisation du document; recherches et réponses sont privées et non mises en cache.
- Les accents, variantes courantes et plusieurs mots donnent des résultats cohérents en français; les recherches vides ou trop larges sont bornées.

## Tranche 6 — accueil, navigation et profil réutilisable

**Avancement partiel :** la navigation commune relie l’accueil, la comptabilité, les biens, les chantiers, la recherche et le profil. L’accueil est devenu un tableau de bord avec accès rapides et une tuile de recherche. Le profil réutilisable est livré dans la tranche 1. Les indicateurs métier (factures en attente, OCR à vérifier, mandats à signer et soldes) et la sélection d’espace partagée restent à construire; le périmètre conserve un espace principal par compte.

- Remplacer l’accueil marketing/générique par un tableau de bord privé après authentification : accès rapides à Comptabilité, Biens et Chantiers, factures en attente, OCR à vérifier, mandats à signer et soldes de chantiers. N’afficher que les actions utiles, et ne pas calculer de conclusion fiscale.
- Créer une navigation commune cohérente avec la page active, retour au tableau de bord et accès au profil. Conserver la même sélection d’espace entre les modules et éviter de présenter des données provenant de deux espaces différents sans indication claire.
- Ajouter une page Profil pour maintenir une seule identité de compte (nom affiché et e-mail vérifié) et les renseignements d’entreprise réutilisables des mandats (adresse, statut professionnel, SIRET selon le cas). Le nom de plateforme reste fixe; un espace principal porte un seul nom dans ce périmètre.
- Afficher des messages d’erreur compréhensibles avec une référence de diagnostic non sensible; fournir une marche à suivre sans exposer les détails techniques ni données privées.

## Tranche 7 — gestion des biens, protection des données et accessibilité

**Avancement partiel :** les adresses et lots peuvent être modifiés, archivés et restaurés sans suppression physique; l’archivage d’une adresse active est refusé lorsqu’un chantier ouvert y est lié, et les nouvelles affectations excluent les biens/lots archivés. Un lien d’évitement vers le contenu, un focus clavier visible pour les contrôles, des cibles de navigation adaptées et des libellés plus contrastés sont ajoutés. Les écritures comptables sont maintenant archivées après confirmation et restaurables avec audit. La revue WCAG/mobile complète (dont contraste, zoom et essais clavier) reste à traiter.

- Ajouter modification et archivage d’une adresse ou d’un lot; préserver l’historique et refuser la suppression définitive lorsqu’il existe des écritures, pièces ou chantiers liés.
- Le registre remplace la suppression immédiate par une confirmation d’archivage, puis propose une restauration auditée; cette règle est livrée pour les écritures autonomes. Les écritures liées à un paiement de facture restent modifiables depuis leur flux canonique.
- Compléter les états vides avec une prochaine action claire et des liens cohérents entre Biens, Comptabilité, Factures et Chantiers.
- Faire une revue WCAG 2.2 AA des contrastes, focus clavier visible, ordre de tabulation, annonces de succès/erreur, libellés, zoom et reflow mobile; corriger les écarts vérifiés.
- Tester les parcours au clavier et sur petit écran, notamment formulaire de facture, revue OCR, recherche et impression du mandat.
- Le périmètre initial conserve un espace principal par compte. Ne planifier plusieurs espaces que si plusieurs entités/propriétaires deviennent un besoin confirmé.

## Travaux distincts toujours nécessaires avant usage réel

- Tester l’analyse antivirus propre/suspecte et le refus si ClamAV est indisponible; configurer rétention, chiffrement et copie hors site des sauvegardes, puis faire une restauration de bout en bout.
- Tester les parcours propriétaire/invité en environnement protégé, y compris l’isolation des documents et résultats OCR; configurer les autorisations Cloudflare Access des invités.
- Importer et rapprocher le classeur existant, faire valider les catégories et exports fiscaux, et obtenir une revue métier/juridique du mandat et du niveau de signature requis.
- La synchronisation Google/Microsoft/SFTP et la fourniture d’une signature qualifiée restent hors de cette tranche produit.

## Ordre proposé et dépendances

1. Valider la politique d’identité (qui est le mandant/mandataire, quand le SIRET est requis), la situation fiscale du propriétaire et le traitement des règlements via le mandataire; définir le profil et le périmètre fiscal annuel.
2. Implémenter le profil réutilisable et le préremplissage, puis versionner le schéma des mandats.
3. Concevoir puis générer le nouveau PDF à partir du schéma versionné; contrôler les documents signés existants.
4. Exposer les catégories et états de revue avant de générer automatiquement les écritures liées aux factures et paiements.
5. Unifier la création et la liaison facture/écriture en transaction, avec idempotence et réconciliation projet.
6. Indexer et exposer la recherche OCR globale sur le modèle de facture unifié.
7. Remplacer l’accueil générique, unifier la navigation et la sélection d’espace, puis gérer les biens et les protections de suppression.
8. Faire les corrections d’accessibilité/mobile, synchroniser l’architecture et effectuer la recette fonctionnelle puis opérationnelle.

## Sources examinées

- `docs/product-spec.md`
- `docs/architecture.md`
- `docs/superpowers/plans/2026-11-21-web-foundation.md`
- `web/src/app/chantiers/project-workspace.tsx`
- `web/src/app/page.tsx`
- `web/src/app/comptabilite/annual-ledger.tsx`
- `web/src/app/api/accounting/entries/route.ts`
- `web/src/server/mandate-pdf.ts`
- `web/src/app/comptabilite/annual-ledger.tsx`
- `web/src/app/api/projects/[projectId]/invoices/route.ts`
- `web/src/app/api/projects/[projectId]/debours/route.ts`
- `infra/postgres/migrations/0001_initial.sql`, `0005_invoice_line_extraction.sql`, `0007_invoice_search_indexes.sql`, `0017_invoice_payment_accounting.sql`, `0018_global_ocr_search.sql`, `0019_property_archive.sql`, `0020_payment_idempotency.sql`, `0021_invoice_creation_idempotency.sql`, `0022_ledger_entry_archive.sql`, `0023_supplier_refund_accounting.sql`
- [BOFiP — régime réel des revenus fonciers, conditions et année de paiement](https://bofip.impots.gouv.fr/bofip/3974-PGP.html/identifiant=BOI-RFPI-DECLA-20-20191113)
- [BOFiP — travaux, acompte et paiement](https://bofip.impots.gouv.fr/bofip/4052-PGP.html/identifiant=BOI-RFPI-BASE-20-30-30-20151228)
- [Impots.gouv.fr — quels travaux peuvent être déduits](https://www.impots.gouv.fr/particulier/questions/quels-travaux-puis-je-deduire-de-mes-revenus-fonciers)

## Progression au 2026-11-30 — protection des écritures

La suppression d’une écriture comptable est maintenant conçue comme un archivage logique réversible. La migration `0022_ledger_entry_archive.sql` conserve l’auteur et l’horodatage d’archivage; le registre courant ignore les écritures archivées, tandis que l’interface permet de les afficher et de les restaurer. Les deux transitions sont inscrites dans le journal d’audit avec un instantané de la date, du libellé, du montant et de l’année. Les écritures liées à un paiement de facture restent gérées depuis leur facture et ne peuvent pas être archivées depuis le registre.

Cette évolution couvre la protection contre une suppression accidentelle et le parcours de restauration de la tranche 7. Lint `npm run lint -- src` et build `npm run build` validés avec Node 24.15.0 le 2026-11-30. Le commit `37ffe44` et la migration `0022` ont été déployés sur le CT 106; le service est `healthy`.

## Progression au 2026-12-01 — remboursements fournisseurs

Le chantier peut maintenant saisir un remboursement effectivement reçu en le reliant à sa facture et à un justificatif. Le montant est plafonné au total des paiements déjà enregistrés, diminué des remboursements antérieurs. Un mouvement crée dans la même transaction une recette annuelle à la date de réception, sans catégorie ni décision fiscale automatique, et les deux vues partagent la même référence. L’audit conserve le destinataire du remboursement; le rapprochement du pot ne compte comme trésorerie du mandataire que les fonds qu’il a réellement reçus. Les paiements directs du propriétaire ne sont plus imputés au pot du mandataire.

Un avoir non remboursé n’est pas enregistré comme une recette. Son rapprochement avec une facture future et l’examen fiscal des recettes restent ouverts. Les remboursements historiques déjà liés à une facture peuvent créer leur écriture annuelle depuis le chantier; ceux sans facture liée peuvent maintenant être associés manuellement à une facture du même chantier.

## Progression au 2026-12-01 — audit des dépendances

L’audit npm a détecté une vulnérabilité critique dans la dépendance de développement transitive `cross-spawn` `7.0.6`. Le verrou a été mis à jour vers `7.1.2`; l’audit complet (`npm audit`) ne signale plus de vulnérabilité. Les 19 tests du domaine, le lint et le build Next passent sous Node 24.15. Le commit `b80ce51` a été poussé sur `main` et déployé sur le CT 106; l’image a été construite sans vulnérabilité signalée par `npm ci`.

## Progression au 2026-12-01 — indicateurs du tableau de bord

La page d’accueil affiche quatre indicateurs issus d’une route privée sans cache : factures avec un solde restant, extractions ou lignes OCR à revoir, mandats pour lesquels une signature manque, et nombre de chantiers ayant un solde opérationnel à rapprocher. Les soldes sont calculés avec la fonction commune de rapprochement utilisée par le chantier; les totaux propriétaire/mandataire restent des soldes de trésorerie et ne qualifient pas les dépenses fiscalement. Chaque carte ouvre le module où traiter les éléments. Les 19 tests du domaine, le lint et le build Next passent sous Node 24.15. Le commit `762cef1` a été déployé sur le CT 106 le 2026-12-01; le service est `healthy` et répond `401` sans identité Cloudflare Access, comme attendu.

## Progression au 2026-12-02 — réconciliation des remboursements historiques

Depuis un chantier, le propriétaire peut créer à la demande l’écriture annuelle d’un remboursement fournisseur historique et, s’il n’a pas encore de facture liée, l’associer à une facture du même chantier. Le serveur vérifie que la facture appartient au chantier, verrouille son solde et refuse les remboursements supérieurs aux paiements nets déjà enregistrés. La transaction rattache l’écriture et les pièces de la facture et du remboursement, conserve l’année de réception, le destinataire et un statut « à vérifier », puis journalise le rapprochement. Le verrouillage du mouvement et la référence stable rendent l’action répétable sans doublon. Aucun traitement fiscal n’est décidé. Un mouvement dont la facture ou le bien n’est pas disponible reste à résoudre manuellement. Les 19 tests du domaine, le lint et le build Next passent sous Node 24.15. Les requêtes PostgreSQL de contrôle du rattachement et du solde ont été exécutées sur la base de production avec des identifiants aléatoires et n’ont retourné aucune donnée métier. Le commit `41cdac8` a été déployé sur le CT 106 le 2026-12-02; le service est `healthy` et la nouvelle route privée répond `401` sans identité Cloudflare Access, comme attendu.

## Progression au 2026-12-02 — lisibilité et actions tactiles

Les textes secondaires pâles du tableau de bord, de la page d’accueil et du pied de page utilisent maintenant une couleur plus sombre. Les liens d’action des cartes du tableau de bord ont une taille de texte de 12 px et une hauteur minimale de 44 px pour faciliter l’activation au toucher. Le build de production Next.js a réussi et le commit `48d8721` est déployé sur le CT 106; l’application est `healthy`. La revue complète du contraste, du zoom à 400 %, de la navigation clavier et des pages métier sur mobile reste à faire; aucune conformité WCAG globale n’est revendiquée.

## Progression au 2026-12-04 — revue mobile automatisée ciblée

Playwright et axe couvrent maintenant sept parcours Chromium à 320 × 740 px avec réponses API fictives. Les audits WCAG 2.2 A/AA ne signalent aucune violation sur la comptabilité, la recherche avec extrait OCR, le profil et les formulaires de biens. Les parcours vérifient aussi les cibles de 44 px, le reflow sans débordement avec des noms longs, le défilement horizontal du tableau au clavier et le lien d’évitement jusqu’au contenu principal. Cette passe reste automatisée et ciblée : elle ne remplace pas les essais avec lecteur d’écran, la vérification visuelle du zoom/impression, ni la revue des formulaires OCR et mandat sur données de test.

Le commit `68a9453` a été déployé sur le CT 106 le 2026-12-04. La migration n’a appliqué aucun changement : les migrations `0001` à `0023` étaient déjà enregistrées. Le conteneur applicatif est `healthy` et l’URL locale répond `401` sans identité Cloudflare Access, comme attendu. Le nettoyage du cache de build Docker a libéré 7,308 Go; l’espace libre est passé de 3,7 à 12 Go. Les images actives et les volumes de PostgreSQL, documents et ClamAV ont été conservés.

## Progression au 2026-12-05 — formulaires chantier sur mobile

Les parcours Playwright sur données API fictives couvrent maintenant le formulaire d’ajout de facture, l’édition clavier d’une ligne OCR à vérifier, le préremplissage du brouillon de mandat et ses liens PDF à 320 × 740 px. Axe ne relève aucune violation WCAG 2.2 A/AA sur la revue OCR ni sur le mandat. Cette passe a révélé puis corrigé le débordement horizontal du tableau facture et la cible de téléchargement PDF trop petite; le texte de l’empreinte SHA-256 se replie aussi dans le mandat. Les neuf parcours Chromium, les 19 tests du domaine, le lint et le build de production passent via `scripts/web.ps1 all`. Il s’agit de tests navigateur automatisés; aucune revue visuelle manuelle ni recette sur pièces réelles n’est déclarée.

## Progression au 2026-12-05 — revue PDF de mandat fictif

La procédure `scripts/web.ps1 pdf-review` appelle le générateur PDF serveur réel avec un jeu de données fictif, vérifie les champs obligatoires et la pagination par PDF.js, puis rend chaque page en PNG avec Chromium pour inspection. Le 5 décembre, le document s’est rendu en deux pages avec les accents, les parties, l’objet, le plafond, les conditions, les signatures et l’empreinte visibles; aucun débordement, chevauchement ou texte coupé n’a été observé. Les artefacts sont temporaires et n’utilisent aucune donnée réelle. Cette vérification automatisée du rendu suivie d’une inspection des images ne constitue pas un essai manuel dans le navigateur; l’impression depuis le navigateur, le zoom à 400 % et le lecteur d’écran restent à valider.

## Progression au 2026-12-07 — déploiement scripté et synchronisation de l’architecture

L’accès SSH direct depuis ce poste a répondu `compta-immo`; l’inspection en lecture seule du conteneur a confirmé la stack `compta-immo-app` sur `/opt/compta-immo-app`, avec PostgreSQL et ClamAV sains. Le déploiement du commit `ca77bed` a été exécuté par `scripts/deploy.ps1 deploy`, dans un worker PowerShell caché. Le script vérifie le checkout distant propre sur `main`, récupère la branche en fast-forward, construit l’image, exécute les migrations idempotentes, recrée l’application, attend `healthy` et contrôle le `401` local sans Access. Les migrations `0001` à `0023` ont toutes été ignorées comme déjà appliquées; aucune suppression de conteneur de données ou de volume n’a été faite.

Le lancement a révélé un défaut de séquencement : le CT ne possédait pas encore `scripts/deploy-host.sh` quand le premier worker l’a appelé. Le correctif fait maintenant le contrôle du checkout et le `git pull --ff-only` avant d’appeler le script; cette correction est dans `ca77bed`. La procédure et cette garde sont dans `scripts/README.md` et `AGENTS.md` afin d’éviter les commandes de déploiement manuelles. Les scripts PowerShell et Bash ont passé leurs contrôles de syntaxe locale.

La revue interactive clavier/zoom n’a pas pu être faite dans cet environnement : le pont Windows Computer Use et l’hôte navigateur intégré étaient tous deux indisponibles. Les tests Playwright existants sont automatisés et utilisent Chromium avec API fictives; ils ne remplacent pas le contrôle manuel, ne testent pas une véritable mise à l’échelle navigateur à 400 % et ne valident pas un lecteur d’écran. Le worker `0d0601025b3b47779be265b41f0dd83a` s’est terminé avec succès : lint et build OK, 19/19 tests de domaine, 9/9 parcours Playwright, avec Node 24.15.0. Ce résultat reste une vérification automatisée, pas une navigation manuelle observée.

L’architecture décrit maintenant le déploiement observé, les remboursements déjà reliés au registre, l’analyse antivirus configurée, le rendu PDF fictif inspecté et les validations encore ouvertes. Aucune classification fiscale automatique n’a été ajoutée. Le mode pstack/`$poteto-mode` demandé n’était pas exposé dans les outils de cette session; le travail a donc été séquentiel, sans agents ni commandes concurrentes.

## Progression au 2026-12-12 — navigation au clavier sur écran étroit

Sur la page Profil à 320 × 740 px, Chromium affichait seulement 59 % du lien « Chantiers » avant sa prise de focus. Le menu passe désormais sur plusieurs lignes. Le parcours Playwright vérifie que chacun des six liens est entièrement visible avant de recevoir le focus avec Tab, puis que Maj+Tab ramène au lien « Passer au contenu principal » et qu’Entrée place le focus sur le contenu.

Le lanceur Windows sélectionne la première occurrence de chaque exécutable dans le PATH après avoir donné la priorité aux chemins NVM. Cela corrige l’échec observé avec deux installations de `npm.cmd`.

Dans une copie temporaire des sources, `scripts/web.ps1 all` a validé le lint, les 19 tests du domaine, les 9 parcours Chromium avec API fictives et le build de production. Le pilotage de Brave et Firefox a été refusé sur ce poste. La revue interactive à 400 %, le lecteur d’écran et l’impression restent à vérifier.

## Progression au 2026-12-12 — zoom Chromium à 400 % sur le profil

Un essai Playwright ponctuel a réglé le zoom natif à 400 % avec `chrome.tabs.setZoom` dans un profil Chromium temporaire. Sur une fenêtre de 1 280 × 800 px, la zone de contenu mesurait 320 × 200 px CSS. La page Profil avec données fictives tenait sur 320 px de large. À la tabulation, plusieurs champs arrivaient au bord inférieur de la fenêtre et leur contour de focus de 6 px était coupé.

La page réserve désormais 8 px en haut et en bas lors du défilement. Le même essai à 400 % a confirmé que les onze contrôles du formulaire laissent assez de place pour leur contour. Le test permanent reproduit la surface disponible à 320 × 200 px et compare la place autour de chaque contrôle au contour calculé par le navigateur. La revue manuelle, le lecteur d’écran et l’impression restent ouverts.

## Progression au 2026-12-12 — rattachement depuis la comptabilité et restauration

La migration `0024` ajoute le rattachement après import. Dans Comptabilité, ouvrir « Rattacher au chantier » sur la facture ou la pièce du registre, choisir un chantier actif du même bien puis confirmer le partage avec ses membres. Le nom du chantier devient un lien. La même pièce reste stockée une seule fois.

La facture conserve son identifiant, ses lignes OCR et ses paiements. Les paiements existants alimentent les mouvements du chantier sans créer de nouvelle écriture. Un justificatif autonome reste une pièce sans mouvement. La base refuse le rattachement à un autre chantier si le document est déjà affecté. Le retour sur un onglet recharge les données. Deux vues ouvertes simultanément ne reçoivent pas de notification en temps réel.

La CI exécute la sauvegarde et la restauration sur un PostgreSQL 18 isolé avec une pièce fictive. Elle vérifie le rejet d’une archive corrompue, la reprise du service de test, la séparation des données, les droits SQL et la lecture par le compte 1001. Le contrôle sur le CT 106 reste ouvert.
