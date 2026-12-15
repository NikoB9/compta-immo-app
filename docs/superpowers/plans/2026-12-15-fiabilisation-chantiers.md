# Fiabilisation des chantiers — plan de travail

> Pour l’exécution : utiliser superpowers:executing-plans ou superpowers:subagent-driven-development. Les décisions ouvertes doivent être tranchées avant les tâches concernées.

**Objectif :** fiabiliser invitations et factures, importer les mandats PDF et clarifier la situation financière des chantiers.

**Architecture :** conserver PostgreSQL, le stockage privé et les contrôles d’accès existants ; calculer le récapitulatif à partir des enregistrements existants sans compter deux fois les paiements.

**Technologies :** Next.js, TypeScript, PostgreSQL, PDF.js, Tesseract.js, Playwright.

**Spécification :** docs/product-spec.md, complétée par les retours utilisateur.

## Contraintes générales

Originaux privés et accès contrôlé ; montants en centimes ; audit des modifications ; OCR toujours modifiable et sans confirmation automatique. Préserver les données existantes par migrations additives. Sur Windows, utiliser scripts/web.ps1 selon scripts/README.md.

## Décisions à clarifier

- « Plusieurs mandats pour un fichier » : plusieurs mandats par chantier, plusieurs mandats dans un même PDF, ou plusieurs PDF pour un mandat ? Le modèle actuel autorise déjà plusieurs mandats par chantier.
- Suppression : proposer une suppression logique avec restauration pour une facture sans paiement et bloquer celles liées à des écritures, en expliquant les liens ; confirmer cette règle métier.
- Définir le sens de « contrat » et les regroupements attendus dans le tableau chantier.
- LiteLLM est une passerelle, pas un moteur OCR autonome. Tout transfert de documents privés vers un fournisseur externe nécessite un choix explicite de l’opérateur.

## Points de vigilance

Tester les invitations expirées, utilisées ou acceptées avec une autre adresse ; les PDF scannés, multipages et les images tournées ; les accès inter-chantiers ; les factures liées à des paiements ; la persistance des mouvements après rechargement et le double comptage.

## Fichiers concernés

- Invitations : web/src/app/api/invitations/accept/route.ts, web/src/app/invitations/accept/ et infra/postgres/migrations/0008_project_invitation_acceptance.sql.
- OCR : web/src/app/chantiers/invoice-ocr.ts et les endpoints OCR de web/src/app/api/.
- Mandats : web/src/app/api/projects/[projectId]/mandates/, web/src/server/mandate-pdf.ts, web/src/server/documents/private-store.ts et web/src/server/project-export-zip.ts.
- Factures : endpoints web/src/app/api/accounting/invoices/ et web/src/app/api/projects/[projectId]/invoices/.
- Tableau chantier : web/src/app/chantiers/project-workspace.tsx et endpoints chantier et débours.

## 1. Invitations

- [ ] Reproduire création, acceptation puis accès avec deux identités ; relever le statut HTTP et l’étape exacte du refus sans enregistrer de jeton ni donnée personnelle.
- [ ] Ajouter un test PostgreSQL du parcours complet et des invitations expirées, révoquées, déjà utilisées ou acceptées avec une autre adresse ; vérifier que le défaut reproduit échoue.
- [ ] Corriger la cause observée dans la fonction SQL, la transaction ou le contrôle d’accès ; afficher un message compréhensible et accéder au chantier après acceptation.
- [ ] Vérifier les tests, le parcours réel et l’isolation des autres chantiers.

## 2. OCR

- [ ] Constituer un jeu de factures anonymisées : PDF texte, scan multipage, photo inclinée et facture à plusieurs lignes, avec fournisseur, date, total et lignes attendus.
- [ ] Mesurer les champs correctement extraits et le temps de traitement local ; consigner les erreurs sans placer de documents privés dans Git.
- [ ] Ajouter des tests sur les défauts observés et améliorer extraction et revue ; signaler les valeurs incertaines sans écraser les corrections humaines.
- [ ] Comparer une solution locale et, si nécessaire, un modèle compatible LiteLLM sur le même jeu, avec coût et confidentialité. Ne retenir un fournisseur externe qu’après accord explicite.
- [ ] Vérifier les factures texte, images et multipages dans le parcours réel.

## 3. Mandats

- [ ] Clarifier le nombre de mandats et de PDF souhaité et écrire les scénarios correspondants.
- [ ] Tester import PDF, téléchargement, export ZIP et refus d’accès inter-chantier ; constater les échecs avant modification.
- [ ] Ajouter une migration additive et un import utilisant le stockage privé ; distinguer PDF importé et mandat généré, conserver son empreinte et ne pas inventer de preuve de signature.
- [ ] Afficher les documents importés et générés et les inclure dans l’export ; vérifier la migration sur données existantes.

## 4. Suppression des factures

- [ ] Après validation de la règle métier, tester une facture sans paiement, une facture avec paiement, les droits invité et la conservation des autres justificatifs.
- [ ] Ajouter la suppression logique et son audit pour les cas autorisés, avec contrôle transactionnel des dépendances et motif lisible pour les cas bloqués.
- [ ] Ajouter l’action et sa confirmation dans les vues chantier et comptabilité ; vérifier listes, recherche, export et soldes après rechargement.

## 5. Tableau chantier

- [ ] Valider un exemple chiffré : contrat, avances, factures, paiements et remboursements, y compris paiements partiels et éléments sans lien.
- [ ] Tester les calculs avec cet exemple et le parcours ajoutant un mouvement puis rechargeant la page ; inclure un paiement lié à une facture afin de détecter le double comptage.
- [ ] Afficher chaque montant, type, date, liens et justificatifs, les soldes calculés et éléments non rapprochés. Signaler clairement l’enregistrement réussi ou l’erreur.
- [ ] Vérifier les états vide, chargé et invité, les pièces, les totaux et l’affichage mobile.

## Validation transversale

- [ ] Exécuter les validations documentées avec scripts/web.ps1, vérifier les migrations PostgreSQL et les parcours utilisateur réels.
- [ ] Documenter les résultats mesurés, les décisions prises et les limites restantes ; distinguer les tests automatisés des vérifications manuelles.

## Précisions validées par utilisateur

- Plusieurs mandats par chantier, avec gestion claire des mandats existants et import de PDF déjà reçus. Cette décision remplace la question correspondante ci-dessus.
- Blocage explicite de la suppression des factures liées à des paiements ou écritures, avec explication de la condition.
- Si OCR local insuffisant, intégrer instance LiteLLM existante, URL, modèle compatible et clé API configurés côté serveur. Ne jamais exposer la clé au navigateur ou au dépôt ; informer du transfert des documents vers le fournisseur configuré.
