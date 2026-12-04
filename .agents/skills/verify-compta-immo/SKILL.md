---
name: verify-compta-immo
description: Vérifier une évolution de Compta Immo en parcourant l’interface et en observant son état final. À utiliser pour les changements d’écran, formulaires, navigation, comptabilité, biens, chantiers, OCR, recherche et mandats.
---

# Vérifier Compta Immo dans le navigateur

Utilise ce guide pour vérifier ce qu’un utilisateur peut réellement faire dans Compta Immo. Le dépôt est une application Next.js située dans `web/`; les routes métier actuelles sont `/`, `/biens`, `/chantiers`, `/comptabilite`, `/configuration-initiale`, `/profil` et `/recherche`.

## Avant de commencer

1. Lis les `AGENTS.md` applicables et le statut Git. Ne modifie ni ne nettoie le travail déjà présent.
2. Identifie l’environnement visé et l’URL. Privilégie une instance locale ou de recette avec des données fictives. L’instance de production est protégée par Cloudflare Access et contient des données privées : ne l’utilise pas pour des essais sans demande explicite.
3. Vérifie les outils réellement présents. Le dépôt contient maintenant Playwright, axe et `npm run test:e2e`; vérifie que le parcours concerné est bien couvert avant de l’exécuter.
4. Si un navigateur contrôlable est disponible, pilote l’interface visible et utilise les libellés accessibles, rôles et noms de liens/boutons. Si tu utilises Playwright, rapporte-le comme vérification automatisée locale, jamais comme navigation manuelle observée.
5. Si un démarrage local est nécessaire, suis `AGENTS.md` pour NVM for Windows. Ne lance pas un second serveur si un processus du projet est déjà actif et ne l’arrête pas sans avoir identifié qu’il a été démarré pour cette vérification.

## Choisir un parcours

Ne parcours que les modules concernés par le changement, ainsi que les vues liées qui doivent rester cohérentes. Les principaux parcours à couvrir au fil du projet sont :

- **Biens et lots** : ouvrir `/biens`, créer ou modifier une adresse et ses lots fictifs, puis vérifier leur présence et les liens proposés aux chantiers.
- **Facture et comptabilité** : ajouter une facture avec un justificatif fictif, vérifier son affichage dans les vues comptabilité et chantier concernées, enregistrer un paiement si cela fait partie de la vérification, puis contrôler le montant, la date, le statut de revue et l’absence de doublon.
- **OCR et recherche** : charger un document fictif non sensible, vérifier que les extractions sont présentées comme des propositions révisables, puis chercher un terme présent uniquement dans son texte pour confirmer le résultat et l’extrait.
- **Mandat** : créer un brouillon avec des données fictives, vérifier le préremplissage et les champs éditables, puis ouvrir le PDF versionné et contrôler accents, valeurs, signatures et pagination.
- **Navigation et accessibilité** : vérifier les liens entre les modules touchés, le focus clavier, les messages d’état et le reflow à petite largeur. Pour une conclusion WCAG, réaliser une revue structurée distincte; quelques essais ne suffisent pas à déclarer la conformité.

## Prouver le résultat

- Avant l’action, note brièvement l’état initial utile. Après l’action, constate l’état final dans l’interface et, si la fonctionnalité l’exige, dans les autres vues liées.
- Pour les changements visuels, conserve des captures avant/après lorsque l’outil le permet; indique viewport et navigateur.
- Pour les données, relève uniquement des identifiants fictifs ou des nombres agrégés. N’inclus pas d’adresses réelles, de contenu de facture, de jetons, de cookies ni de secrets dans les captures ou le compte rendu.
- Après une création, vérifie le rafraîchissement et la reprise de navigation si cela est pertinent; vérifie l’idempotence lorsqu’elle fait partie du changement.
- Nettoie seulement les données fictives créées par cette vérification et seulement si une action réversible est prévue. Ne supprime, ne réinitialise et ne restaure aucune donnée qui préexistait.
- Dans le compte rendu, sépare les parcours réellement observés, les commandes de compilation/lint éventuelles, et les vérifications non faites. Une compilation réussie ne prouve pas qu’un parcours utilisateur fonctionne.

## Limite actuelle de l’automatisation

Playwright utilise Chromium local, des réponses API fictives et un serveur Next de développement; il ne valide ni PostgreSQL, ni l’authentification protégée, ni les permissions réelles. Les tests axe couvrent seulement les routes et états explicitement présents dans `web/e2e/`. Une passe automatisée ne remplace ni les essais avec lecteur d’écran ni les vérifications visuelles de zoom/impression, et ne suffit pas à déclarer la conformité WCAG globale.
