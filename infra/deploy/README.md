# Déploiement autonome

Cette configuration lance PostgreSQL, ClamAV et l’application web dans trois conteneurs. Elle convient à un hôte Docker, y compris une VM Proxmox. PostgreSQL et ClamAV restent sur un réseau privé Docker ; seul le port HTTP de l’application est publié sur `127.0.0.1:3000` pour un tunnel ou un proxy inverse local. ClamAV analyse chaque pièce avant son écriture privée ; l’application refuse les fichiers si le scanner est absent ou ne peut pas répondre.

## Préparer les secrets

Depuis la racine du dépôt :

```sh
cp infra/deploy/.env.example infra/deploy/.env
chmod 600 infra/deploy/.env
openssl rand -hex 32
```

Générez deux mots de passe différents avec `openssl rand -hex 32`. Remplacez les valeurs de `POSTGRES_ADMIN_PASSWORD` et `DATABASE_URL`. Le mot de passe de l’URL `MIGRATION_DATABASE_URL` doit être celui de `POSTGRES_ADMIN_PASSWORD`. Les mots de passe hexadécimaux évitent les caractères qui nécessiteraient un encodage spécial dans une URL PostgreSQL. Le fichier `.env` ne doit pas être ajouté au dépôt.

Renseignez le domaine d’équipe, l’audience de l’application Cloudflare Access, l’origine HTTPS publique exacte et `INITIAL_OWNER_EMAIL` avec l’adresse exacte de la personne autorisée à créer le premier espace. Cette adresse doit correspondre à l’e-mail vérifié par Cloudflare Access. Configurez dans Cloudflare Access une politique qui protège ce nom d’hôte et autorise les personnes prévues avant d’exposer le tunnel.

L’OCR reste local par défaut. Pour proposer en option une seconde lecture par votre passerelle LiteLLM, renseignez `LITELLM_BASE_URL`, `LITELLM_API_KEY` et `LITELLM_VISION_MODEL` dans ce fichier secret. L’URL doit pointer vers une passerelle OpenAI-compatible (l’application ajoute `/v1/chat/completions`, ou seulement `/chat/completions` si l’URL contient déjà `/v1`) ; les connexions HTTP ne sont permises que vers `localhost`, sinon HTTPS est requis. Utilisez un modèle vision compatible avec les images envoyées au format `image_url`. La clé reste dans l’environnement serveur. Par défaut, l’application n’envoie rien sans clic de l’utilisateur. Laissez les trois valeurs vides pour n’avoir aucun agent au niveau du serveur.

L’agent se règle aussi dans la page **Administration** du site : activation, modèle, consignes, fournisseur et test. Pour y enregistrer une autre adresse avec sa propre clé, `SETTINGS_ENCRYPTION_KEY` est nécessaire. `scripts/deploy-host.sh` la génère au déploiement si elle manque et ne remplace jamais une valeur existante. Pour une installation manuelle, utilisez `openssl rand -base64 32`. Si la passerelle est sur Tailscale, la politique d’accès du réseau doit autoriser ce serveur à la joindre en HTTPS (port 443). La clé de l’agent est chiffrée en AES-256-GCM dans PostgreSQL et n’est jamais renvoyée au navigateur. Conservez cette valeur avec les autres secrets : sans elle, la clé enregistrée est illisible et doit être saisie à nouveau. La clé du serveur n’est jamais envoyée à une adresse saisie dans le site.

La copie de la comptabilité vers OneDrive se règle dans **Administration** par le propriétaire. Elle utilise aussi `SETTINGS_ENCRYPTION_KEY` et aucune autre variable. Le conteneur doit pouvoir joindre en HTTPS `login.microsoftonline.com`, `graph.microsoft.com` et les adresses d’envoi que Microsoft indique pour chaque fichier, qui changent selon le compte. Si la clé change, il faut reconnecter OneDrive. Une base restaurée avec la même clé contient aussi la connexion : ne démarrez pas l’application de vérification avec cette clé, sinon elle lancerait ses propres copies quotidiennes. Cette copie ne remplace pas la sauvegarde : elle ne contient ni la base ni les réglages.

L’administrateur peut choisir le mode automatique. Les pages d’une facture mal lue partent alors chez le fournisseur sans clic. Ce mode est désactivé par défaut.

## Initialiser la base

Les commandes Compose ci-dessous supposent que le fichier secret est `infra/deploy/.env` :

```sh
docker compose --env-file infra/deploy/.env up -d database
docker compose --env-file infra/deploy/.env --profile ops run --rm migrate
```

Les migrations sont appliquées dans l’ordre des noms de fichiers. Un registre `app_ops.schema_migration` conserve le SHA-256 de chaque migration ; une migration déjà appliquée est ignorée et une modification ultérieure de son contenu fait échouer l’opération.

Créez ensuite le rôle runtime et appliquez les droits en tant qu’administrateur PostgreSQL :

```sh
docker compose --env-file infra/deploy/.env exec database psql -U compta_admin -d compta
```

Dans `psql`, exécutez :

```sql
\i /infra/postgres/ops/grant_runtime_session_access.sql
\i /infra/postgres/ops/grant_runtime_ledger_access.sql
CREATE ROLE compta_app LOGIN;
\password compta_app
GRANT app_runtime TO compta_app;
```

Les scripts SQL sont montés en lecture seule dans le conteneur PostgreSQL. La commande `\password` évite d’écrire le mot de passe en clair dans l’historique SQL. Utilisez pour `DATABASE_URL` le mot de passe que vous avez défini. Les droits runtime incluent l’appel aux fonctions d’initialisation, mais celles-ci ne peuvent créer qu’un seul premier compte dans une base sans utilisateur ni espace.

## Démarrer l’application

```sh
docker compose --env-file infra/deploy/.env build app
docker compose --env-file infra/deploy/.env --profile ops run --rm migrate
docker compose --env-file infra/deploy/.env up -d app
docker compose --env-file infra/deploy/.env ps
```

Ouvrez ensuite `APP_BASE_URL/configuration-initiale` avec le compte autorisé par Cloudflare Access. Le formulaire crée uniquement le propriétaire et son espace de travail. Ensuite, la page `/biens` permet d’ajouter autant d’adresses et de lots que nécessaire, à tout moment. Le serveur vérifie à nouveau l’identité Access et `INITIAL_OWNER_EMAIL`; la fonction PostgreSQL verrouille l’opération et refuse toute seconde initialisation. Les informations saisies ne sont pas envoyées à Git ni à un script SQL interactif.

Le service conserve les justificatifs dans le volume `private_documents`, monté au chemin privé configuré dans l’image. Les octets ne sont pas placés dans PostgreSQL. Montez ou sauvegardez ce volume avec des permissions accessibles à l’UID 1001 du conteneur. L’image Next.js est construite en mode autonome et démarre avec l’utilisateur non privilégié `nextjs`.

Au premier démarrage, ClamAV initialise puis met à jour sa base de signatures. La durée dépend de l’hôte et du téléchargement. L’application démarre sans attendre : elle reste consultable et refuse les nouveaux fichiers tant que le scanner ne répond pas. La base est gardée dans le volume `clamav_signatures`. Le protocole TCP du scanner n’est ni chiffré ni authentifié ; gardez son port 3310 dans le réseau privé Compose et ne le publiez jamais sur l’hôte.

Configurez le tunnel Cloudflare ou votre proxy inverse pour joindre `http://127.0.0.1:3000`. N’exposez pas les ports PostgreSQL ou ClamAV. Sans JWT Cloudflare Access, l’application répond `401`, sauf sur `/api/health`. Cette adresse renvoie seulement `ok` ou `ko` pour la base, le dossier des pièces et l’antivirus. Elle répond `503` si la base ou le dossier ne fonctionne pas. Un antivirus arrêté est signalé sans rendre l’application défaillante. Docker interroge cette adresse toutes les 30 secondes.

## Mémoire et journaux

Les limites de `docker-compose.yml` visent un serveur de 3 Gio : 320 Mio pour PostgreSQL, 1 792 Mio pour ClamAV et 704 Mio pour l’application, soit 2 816 Mio. Un service qui dépasse sa limite est arrêté puis relancé seul. ClamAV charge ses signatures une seule fois en mémoire : les envois attendent pendant leur mise à jour quotidienne, et `freshclam` n’essaie pas la nouvelle base avant de la donner au scanner. Si cette base est illisible, `/api/health` affiche `"scanner":"ko"` et les envois sont refusés jusqu’à la mise à jour suivante. Pour vérifier la consommation réelle, lancez `docker stats --no-stream`.

Docker garde au plus trois journaux de 10 Mo par service. Les journaux de l’application donnent l’opération, le type et le code de l’erreur, jamais son message.

## Exploitation

- `scripts/deploy-host.sh` fait toute la mise à jour : sauvegarde, construction, migrations, contrôle et retour à la version précédente en cas d’échec. Son fonctionnement est décrit dans [scripts/README.md](../../scripts/README.md). Sans ce script, construisez d’abord l’image avec `docker compose --env-file infra/deploy/.env build app`, appliquez ensuite les migrations avec `docker compose --env-file infra/deploy/.env --profile ops run --rm migrate`, puis démarrez l’application avec `docker compose --env-file infra/deploy/.env up -d app`.
- La sauvegarde exige Docker Compose, `tar` et `sha256sum` sur l’hôte ; exécutez-la depuis la racine du dépôt ou appelez le script par son chemin.
- Sauvegardez PostgreSQL **et** le volume `private_documents` avec `sh infra/deploy/backup.sh`. Le script arrête brièvement l’application pour prendre les deux copies sans écritures applicatives concurrentes, valide les formats et empreintes, protège les fichiers avec les permissions du compte qui l’exécute, puis redémarre l’application. Si l’application était déjà arrêtée, elle est sauvegardée et reste arrêtée. Le dossier de sauvegarde par défaut est `backups/` ; définissez `BACKUP_DIR=/chemin/hors-du-dépôt` pour choisir un volume de sauvegarde externe. Les sauvegardes contiennent des pièces et des données comptables : protégez aussi le volume de sauvegarde, chiffrez-le au repos et stockez-en une copie hors de la machine.
- Pour préparer une restauration sans remplacer la base ou le volume actifs, lancez `sh infra/deploy/restore-staging.sh /chemin/vers/compta-immo-<horodatage>`. Le script vérifie les empreintes, les chemins (pièces d’un espace et signatures de profil) et les types de fichiers de l’archive, crée une base neuve `restore_*` et un volume Docker `compta_restore_documents_*`, restaure les données et les droits enregistrés dans le dump. Le volume restauré appartient au compte applicatif 1001:1001. Les répertoires sont en mode 700 et les fichiers en mode 600. Il supprime ses deux ressources s’il échoue, et les conserve si elles sont créées avec succès afin de permettre la vérification. Les noms exacts sont affichés à la fin. Les SHA-256 détectent une corruption accidentelle ; ils ne prouvent pas l’origine ni l’intégrité contre une modification malveillante. Ne restaurez que vos propres archives de confiance.
- Cette restauration de staging exige le service PostgreSQL actif. Les rôles PostgreSQL sont partagés par le cluster et ne figurent pas dans le dump d’une seule base ; sur un nouveau cluster, créez avant restauration tous les rôles référencés dans les droits du dump, dont `app_runtime`. Le script ne modifie pas les rôles du cluster. Cette étape restaure les archives, mais l’essai de bout en bout via l’application et les parcours propriétaire/invité reste à réaliser avant livraison.
- Tester la détection avec le fichier de test EICAR dans un environnement isolé, puis vérifier que les mises à jour de signatures restent saines. ClamAV réduit le risque sans garantir qu’un document est inoffensif ; la configuration Cloudflare Access, la copie chiffrée/hors site des sauvegardes, la rétention et les parcours propriétaire/invité restent à valider avant une mise en production réelle.
- Pour les mises à jour PostgreSQL majeures, suivez la procédure officielle `pg_upgrade` ; changer simplement le tag de l’image ne migre pas le répertoire de données.

Cette configuration n’installe ni ne configure Proxmox, Cloudflare Access, la planification et le chiffrement des sauvegardes, ni la politique de rétention. Vérifiez le scanner, la politique d’accès et la restauration avant d’y placer des documents comptables.

Références techniques : [image Docker officielle ClamAV](https://docs.clamav.net/manual/Installing/Docker.html), [protocole ClamD INSTREAM](https://docs.clamav.net/manual/Usage/ClamdProtocol.html). Le scanner TCP n’a pas de chiffrement ni d’authentification et doit rester sur un réseau privé.
