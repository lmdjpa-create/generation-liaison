# Entraide indépendante — contrat backend

Application autonome : Node **24+**, HTTP natif et SQLite natif. Le client S3 officiel est utilisé pour les sauvegardes distantes facultatives. Aucun import, compte, jeton, mot de passe, fichier `.env` ou stockage du site Génération Liaison n'est utilisé.

## Lancement (PowerShell)

```powershell
Set-Location entraide-independante
# Facultatif : copier .env.example vers .env et adapter cette configuration locale.
$env:ENABLE_LOCAL_EXCHANGE = 'true'
$env:ENTRAIDE_PILOT_CITY = 'Lyon'
npm start
```

URL par défaut : **http://127.0.0.1:3100**. Exécuter `npm ci --ignore-scripts` avant `npm test` ou l'activation des sauvegardes distantes.

Le port est choisi par `ENTRAIDE_PORT` en priorité, puis par `PORT` lorsqu'il est fourni par l'hébergeur, et enfin par défaut à `3100`. Une écoute hors boucle locale exige toujours `ENTRAIDE_PUBLIC_ORIGIN` en HTTPS et un proxy TLS. Cette compatibilité ne configure pas à elle seule le déploiement.

Sur un service web Render, `ENTRAIDE_RENDER_ORIGIN=true` permet d'utiliser son `RENDER_EXTERNAL_URL` HTTPS à défaut d'une origine explicite ; `ENTRAIDE_PUBLIC_ORIGIN` reste prioritaire pour un domaine personnalisé. Cette option ne doit être utilisée que sur Render.

Les quotas par adresse utilisent l'adresse de la connexion TCP, pas les en-têtes transmis par un proxy. Derrière Render, plusieurs visiteurs peuvent donc partager un même quota et être bloqués ensemble. Ne pas mettre le service à disposition du public avant d'avoir défini et vérifié une frontière de confiance adaptée : accepter aveuglément `X-Forwarded-For` permettrait de falsifier les adresses, notamment depuis un autre service accessible sur le réseau privé.

Sur Render, les [règles d'accès IP entrantes](https://render.com/docs/inbound-ip-rules) ne s'appliquent pas aux communications entre services sur le réseau privé. Elles ne suffisent donc pas à établir seules cette frontière de confiance.

`GET /health` vérifie que le serveur peut lire la table des paramètres SQLite et renvoie `200 {"status":"ok"}` ou `503` en cas d'erreur, sans divulguer les détails internes. Ce contrôle convient à une sonde HTTP de l'hébergeur ; il ne vérifie ni la persistance du disque, ni la livraison des emails, ni l'activation du pilote.

`ENTRAIDE_MAINTENANCE=true` bloque toutes les requêtes sauf `GET /health`, y compris celles provenant du réseau privé, avec une réponse `503`. Cette option permet de préparer un hébergement sans ouvrir les inscriptions ni les autres fonctionnalités. Elle ne configure ni les sauvegardes ni la protection des quotas ; ne la désactiver qu'après vérification de ces protections. Sa valeur doit être `true` ou `false`.

Par précaution, le serveur refuse de démarrer sur une interface non locale lorsque Render est détecté et que la maintenance applicative n'est pas activée, y compris avec un domaine personnalisé. Cette protection devra être remplacée après conception et vérification d'une frontière de confiance fiable pour les quotas.

Une passerelle expérimentale est préparée mais n'est pas activée : `ENTRAIDE_GATEWAY_SECRET` est facultatif et doit être un secret aléatoire de 32 octets encodé en 64 caractères hexadécimaux minuscules. Lorsqu'il est configuré, le serveur refuse toute requête applicative sans ce secret et une adresse IP valide ; seul `GET /health` reste accessible. La passerelle proposée remplace les en-têtes fournis par le client et refuse les sous-requêtes Workers. Ne jamais afficher ni enregistrer ce secret dans le dépôt. Ces composants n'ont pas encore été vérifiés ensemble sur Cloudflare et Render : ne pas les activer ni retirer le blocage de maintenance avant tests réels de falsification, de redirection et de confidentialité, ainsi que validation des autres protections d'exploitation.

[Cloudflare précise](https://developers.cloudflare.com/fundamentals/reference/http-headers/#cf-connecting-ip) que l'adresse `CF-Connecting-IP` peut être modifiée dans certaines sous-requêtes Workers et que l'option Pseudo IPv4 « Overwrite Headers » remplace les adresses IPv6. Avant toute activation, vérifier en conditions réelles l'origine des requêtes, le refus des sous-requêtes et la configuration des adresses IP ; les tests locaux ne prouvent pas ces propriétés de la plateforme.

Le Blueprint séparé `entraide-independante/render.yaml` décrit un service Render en maintenance avec un disque de 1 Go, sans modifier le service principal. Il ne crée rien tant qu'il n'est pas appliqué ; sa création entraîne une facturation. L'application du Blueprint nécessite que cette version du code soit disponible sur la branche GitHub choisie. Son mode maintenance doit rester actif jusqu'à résolution des blocages ci-dessus.

L'interface servie par l'application utilise une politique CSP avec un nonce renouvelé à chaque réponse : seul son script autorisé peut s'exécuter, les connexions restent limitées à son origine et l'intégration dans une autre page est interdite. Les styles intégrés restent autorisés.

Sans `ENABLE_LOCAL_EXCHANGE=true` exact, dons/troc désactivés. Comptes autonomes et informations de préparation restent disponibles. Stockage par défaut : `data/entraide.sqlite`, dans ce dossier ; `ENTRAIDE_DATA_DIR` doit rester un sous-dossier de l'application. Ne jamais exposer le dossier `data/`. Aucun fichier du dossier parent n'est lu. Le serveur sert uniquement son propre `index.html` à `/` et `/index.html`.

Sur Linux, `ENTRAIDE_REQUIRE_MOUNT=true` empêche le démarrage si le dossier de données n'existe pas ou n'est pas lui-même un point de montage actif. Monter le disque sur ce dossier exact avant d'activer cette option. Ce contrôle ne prouve pas que le disque est persistant ni qu'il est sauvegardé : vérifier séparément son type, sa configuration et la restauration des sauvegardes. L'option échoue explicitement hors Linux.

Les instantanés automatiques d'un disque Render ne remplacent pas une sauvegarde cohérente de SQLite : [Render déconseille leur restauration pour une base de données](https://render.com/docs/disks#restoring-a-custom-database). Prévoir des sauvegardes de la base hors du disque et tester leur restauration avant publication.

Selon les [limites des disques Render](https://render.com/docs/disks#disk-limitations-and-considerations), un autre service, une tâche ponctuelle ou un cron Render ne peut pas accéder directement au disque de l'application. La production de la copie cohérente doit donc être effectuée là où le disque est accessible.

La sauvegarde OVH reste **désactivée par défaut**. Si `ENTRAIDE_BACKUP_ENABLED=true`, le processus crée une copie SQLite cohérente au démarrage puis après chaque intervalle de 24 heures suivant la dernière réussite. Il la transmet au conteneur OVH de Paris, relit tout l'objet pour vérifier sa taille, son SHA-256 et son chiffrement AES-256, puis publie et relit un manifeste. En cas d'échec, il journalise une erreur sans détail sensible et réessaie après une heure. Les identifiants `ENTRAIDE_BACKUP_S3_ACCESS_KEY` et `ENTRAIDE_BACKUP_S3_SECRET_KEY` doivent être saisis comme secrets par leur propriétaire, jamais dans le dépôt ou en ligne de commande. Ils ne doivent donner accès qu'au conteneur de sauvegarde.

Pour préparer une restauration, récupérer le nom du manifeste `.json` confirmé dans les journaux ou dans le préfixe `entraide/` du conteneur, puis exécuter `npm run download-backup -- MANIFESTE NOUVEAU_FICHIER` dans un environnement privé disposant des mêmes identifiants S3. Le fichier ne doit pas déjà exister. Ensuite, utiliser `npm run prepare-restore -- NOUVEAU_FICHIER NOUVEAU_DOSSIER_PRIVE` et vérifier la copie isolée avant toute mise en service. Ne jamais restaurer directement sur la base active.

La conservation choisie est **sans suppression automatique** : aucune durée maximale n'est fixée, et l'espace ainsi que les coûts doivent être surveillés. Un transfert interrompu peut laisser un objet sans manifeste ; ce n'est pas une sauvegarde confirmée. Le conteneur existant n'a ni Object Lock ni versioning, et ses identifiants d'écriture peuvent permettre des suppressions : une sauvegarde peut donc être perdue en cas de compromission. Une supervision effective et des exercices réguliers de restauration restent indispensables avant ouverture. Le contrôle `/health` ne vérifie pas les sauvegardes.

La commande `npm run check-backup -- HEURES` contrôle la présence et l'âge du manifeste le plus récent, puis relit et vérifie le contenu et le chiffrement de la sauvegarde correspondante. `HEURES` est un nombre entier de 1 à 720, à choisir selon la politique d'exploitation. Elle exige seulement les droits de lister et lire le préfixe ; elle ne supprime ni n'écrit d'objet. Pour une surveillance indépendante, prévoir une identité S3 distincte limitée à ces droits de lecture, dont les identifiants sont saisis dans les mêmes variables `ENTRAIDE_BACKUP_S3_ACCESS_KEY` et `ENTRAIDE_BACKUP_S3_SECRET_KEY` du service de surveillance, et non dans le dépôt. Ces droits doivent être vérifiés sur OVH : la commande ne les configure pas. Les lectures distantes sont interrompues après cinq minutes ou en cas d'annulation, y compris pendant la réception du contenu. Un échec produit un code de sortie non nul et un diagnostic sans secret. Ce contrôle n'est pas planifié et ne constitue pas à lui seul une alerte : il faut une exécution indépendante, une notification testée et une surveillance de l'absence d'exécution. Il ne garantit pas non plus qu'un objet accessible en écriture n'a pas été remplacé, ni la possibilité effective de restaurer la base.

[OVHcloud indique](https://docs.ovhcloud.com/en/guides/storage-and-backup/object-storage/s3-identity-and-access-management) qu'en l'absence d'autorisation ou de refus explicite dans une politique utilisateur, les ACL sont aussi évaluées. Un profil de lecture affiché ne démontre donc pas, à lui seul, le refus effectif d'écriture ou de suppression. Un refus limité à `PutObject` et `DeleteObject` ne couvre pas nécessairement d'autres modifications, par exemple celles des ACL ou des règles de cycle de vie. Vérifier séparément la politique, les ACL et les droits effectifs, sans écraser ni supprimer d'objet et sans exposer les identifiants.

Les [notifications Render](https://render.com/docs/notifications) couvrent l'échec d'une tâche cron exécutée, mais ne constituent pas une preuve d'alerte lorsqu'elle ne démarre pas. Une surveillance de son absence doit fonctionner hors de Render, recevoir un signal uniquement après une vérification réussie, alerter après le délai convenu et être elle-même vérifiée par un essai d'absence de signal. Aucune solution de ce type n'est encore configurée. Une autre piste est la lecture des événements Render : l'[API](https://api-docs.render.com/reference/list-events) expose les fins de tâches et leurs statuts, mais il faudrait vérifier les droits minimaux, distinguer les exécutions manuelles de celles attendues et tester les alertes ; un simple accès « lecture seule » global peut aussi donner accès à des secrets. Ne pas transmettre les clés OVH ou Render à un service externe.

À titre d'étude, [Healthchecks.io](https://healthchecks.io/docs/) propose une alerte en cas de signal absent et un [niveau gratuit](https://healthchecks.io/pricing/). Son URL de signal est un secret ; ne pas lui transmettre les sauvegardes ni les journaux. Son [API de signal](https://healthchecks.io/docs/http_api/) peut répondre `200` même si le contrôle est introuvable ou si le signal est ignoré pour limitation : un code HTTP seul ne prouve donc pas que le signal a été enregistré. Avant tout choix ou activation, vérifier la confidentialité, l'indépendance, le comportement des exécutions manuelles et la réception effective d'une alerte ; ce service n'est pas configuré.

`ENTRAIDE_PILOT_CITY` est facultatif : sans lui, **plusieurs communes sont possibles**. Avec lui, seules cette commune et les annonces correspondantes sont proposées publiquement ; création et approbation hors commune refusées. Casse/espaces normalisés, pas les accents/ponctuation. Ce contrôle de libellé **n'est ni une preuve de résidence ni une géolocalisation**. Les auteurs peuvent retirer leurs anciennes annonces hors périmètre ; contacts déjà acceptés restent révocables.

## Comptes extérieurs, future fédération et promotion

- Inscription **gratuite**, compte propre à ce service : aucun accès à Génération Liaison, aucune création de compte sur ce site.
- **Accès direct des comptes Génération Liaison non opérationnel.** La future fédération unidirectionnelle entrante reste à concevoir séparément. Aucun pont SSO, échange de jetons ou partage de mots de passe.
- `GET /api/status` → `{"app":"entraide-independante","services":[Service],"federation":Federation,"email":{"available":boolean,"verificationRequired":boolean}}`.
- `GET /api/services` → `{"services":[Service],"federation":Federation}`.
- `Service` : `{id,name,status,promotion}` ; identifiants `local-exchange`, `social-network`, `agenda`. Dons/troc : `pilot|disabled` ; **réseau social et agenda : `preparing`**.
- `Federation` : `{"status":"not_available","direction":"inbound-only","message":"…non opérationnel…"}`.
- `GET /api/social-network` et `GET /api/agenda` → `{"status":"preparing","promotion":Promotion}`. Aucun autre fonctionnement de ces projets n'est implémenté.
- `Promotion` : `{title,message,url}`. Message promotionnel Génération Liaison fourni pour **chaque** service, sans connexion automatique. URL `null` tant que `ENTRAIDE_GENERATION_LIAISON_URL` n'est pas configurée avec l'adresse HTTPS officielle ; aucune adresse n'est inventée. Les routes dons/troc incluent aussi un en-tête `Link` vers cette URL si configurée. L'interface doit afficher ces informations.

## Authentification autonome

Corps JSON, `Content-Type: application/json`. Mot de passe de 12 à 128 caractères ; email normalisé. Aucune identité de donneur n'est inférée depuis l'email.

| Route | Corps | Réponse |
| --- | --- | --- |
| `POST /api/auth/register` | `{email,password}` | `201 {token,expiresAt,user}` |
| `POST /api/auth/login` | `{email,password}` | `200 {token,expiresAt,user}` |
| `GET /api/auth/me` | Aucun | `200 {user}` |
| `POST /api/auth/logout` | Aucun | `200 {"loggedOut":true}` |
| `POST /api/auth/email/send` | Aucun | Session requise ; demande d'envoi d'un code de vérification |
| `POST /api/auth/email/verify` | `{code}` | Session requise ; `200 {user}` avec email vérifié |
| `POST /api/auth/password/request` | `{email}` | `200 {"accepted":true}` sans révéler si le compte existe |
| `POST /api/auth/password/reset` | `{email,code,newPassword}` | `200 {"changed":true}` ; déconnexion de toutes les sessions |
| `POST /api/account/password` | `{currentPassword,newPassword}` | `200 {"changed":true}` ; déconnexion de toutes les sessions |
| `DELETE /api/account` | `{password}` | `200 {"deleted":true}` |

`User` (visible uniquement à ce compte) : `{id,email,role,identitySource:"local",accessScope:"local-exchange-only",emailVerified,verificationRequired,emailAvailable,participating}`. `role` : `member|admin`. L'inscription publique ne peut pas choisir son rôle. Email/password ne sont pas retournés par les API d'annonces ou de contacts.

Les routes privées attendent **`Authorization: Bearer <token>`**. Jeton aléatoire 256 bits, conservé uniquement haché en base, expiration 7 jours, maximum 10 sessions par compte. Logout invalide la session ; suppression de compte invalide toutes ses sessions. Stockage des mots de passe par scrypt avec sel aléatoire individuel. Aucun cookie de session ou jeton Génération Liaison n'est accepté. Garder le jeton en mémoire côté navigateur plutôt que dans une URL ; ne jamais l'envoyer à un autre site.

Le changement de mot de passe exige une session valide et le mot de passe actuel, applique les limites de tentatives de connexion et invalide toutes les sessions du compte. Il ne modifie aucun autre compte. Ce n'est pas une récupération en cas d'oubli.

La vérification et la récupération sont **désactivées sans configuration d'envoi**. Pour les préparer, configurer dans le `.env` propre au service `ENTRAIDE_RESEND_API_KEY` et `ENTRAIDE_MAIL_FROM`, avec un domaine d'expédition vérifié chez Resend ; aucune clé ni configuration du site parent n'est réutilisée. Activer `ENTRAIDE_EMAIL_VERIFICATION_REQUIRED=true` seulement après validation réelle de l'envoi et du fonctionnement : les membres et modérateurs doivent alors vérifier leur adresse avant d'utiliser les fonctions privées du pilote ou de modération. La consultation publique et les actions de retrait restent possibles. Les anciens comptes migrés ne sont pas considérés vérifiés.

Les codes aléatoires sont communiqués par email, saisis dans l'interface et jamais placés dans une URL ; seuls leurs condensats sont stockés. Ils expirent après 15 minutes, sont à usage unique et soumis à des quotas. La récupération exige une adresse déjà vérifiée ; sa demande renvoie une réponse générique même en cas d'adresse inconnue ou d'échec d'envoi, lequel est journalisé sans détails privés. La réponse ne garantit pas la livraison. Une réinitialisation révoque toutes les sessions du compte. La vérification d'un domaine chez le fournisseur ne suffit pas : la configuration du service et la livraison réelle doivent être validées avant utilisation en production.

## Annonces publiques et participation

Préfixe `/api/local-exchange`.

`Listing` :

```json
{"id":"UUID annonce","kind":"don","title":"Chaise","description":"En bon état.","city":"Lyon","own":false,"status":"published"}
```

| Route | Corps | Réponse |
| --- | --- | --- |
| **`GET /`**, anonyme autorisé | Aucun | `200 {"enabled":true,"listings":[Listing]}` |
| `GET /participation` | Aucun | `200 {"participating":boolean}` |
| `PUT /participation` | `{"enabled":boolean}` | `200 {"participating":boolean}` |
| `POST /` | `{kind:"don"\|"troc",title,description,city}` | `201 {"listing":Listing}` en `pending`, `own:true` |
| `PATCH /:id` | `{kind,title,description,city,revision}` | Auteur uniquement : `200 {"listing":Listing}` en attente |
| `DELETE /:id` | Aucun | Auteur seulement : `200 {"removed":true}` |
| `POST /:id/report` | `{reason}` | `201 {"report":{"id":"UUID","status":"open"}}` |

- Lecture anonyme : **annonces approuvées seulement**, `own:false`, aucune identité de compte, email, téléphone, adresse précise, photo ou information de profil. L'UUID est celui de l'annonce, pas celui du donneur.
- Avec une session autonome valide, même route et même JSON ; les propres annonces en attente sont également visibles, avec `own:true`. Un jeton présenté mais invalide reçoit `401`, pas de repli anonyme silencieux.
- Pour ses annonces en attente, l'auteur reçoit aussi une `revision` opaque. Il peut les modifier avec cette version : un changement concurrent ou une publication renvoie `409` ; une annonce publiée ne peut pas être modifiée, mais peut être retirée.
- Recherche sur l'ensemble des annonces visibles avant pagination : paramètres facultatifs `q` (titre ou description, 100 caractères maximum), `city` (commune, 80 caractères maximum), `kind` (`don` ou `troc`) et `offset`. La recherche ignore la casse et les accents, et les critères se cumulent. Aucun filtre ne rend visibles les annonces en attente d'un autre compte.
- Toutes les autres routes exigent la connexion. Publier/signaler/demander un contact exige aussi la participation volontaire `PUT /participation {"enabled":true}` ; l'inscription gratuite seule ne donne accès à aucune information de donneur.
- `kind` : `don|troc` seulement, pas de paiement/prix. `status` : `pending|published`. Chaque annonce nécessite un acte de modération humaine avant publication.
- Motifs `arnaque`, `contenu`, `autre` **acceptés**, ainsi que texte explicatif (500 caractères). Aucun nom, adresse ou numéro requis. Un signalement par compte/annonce ; seuls l'auteur voit/signale sa propre annonce en attente.
- Retrait définitif : annonce, demandes, messages et informations de donneur associés supprimés.
- Quitter le pilote retire les annonces du compte, supprime ses demandes/messages/informations partagées, anonymise ses signalements. Réactivation sans restauration possible.
- Désactivé : `GET /` retourne anonymement `{"enabled":false,"listings":[]}` ; les autres routes dons/troc renvoient `503 disabled` après contrôle d'accès.

## Contact et informations volontairement partagées

`ContactRequest` :

```json
{"id":"UUID","listingId":"UUID","direction":"incoming","status":"pending","createdAt":"ISO","updatedAt":"ISO"}
```

Direction : `incoming` pour le donneur/auteur, `outgoing` pour le demandeur. État : `pending|accepted|refused|closed`. Aucune identité de compte.

Préfixe `/api/local-exchange` ; toutes ces routes sont privées.

| Route | Corps | Réponse |
| --- | --- | --- |
| `POST /:id/contact-requests` | Aucun ou `{}` | `201 {"request":ContactRequest}` |
| `GET /contact-requests` | Aucun | `200 {"requests":[ContactRequest]}` ; `available` indique si l’annonce et les deux comptes permettent actuellement les échanges |
| `PATCH /contact-requests/:requestId` | `{decision:"accepted"\|"refused"\|"closed"}` | `200 {"request":ContactRequest}` |
| `GET /contact-requests/:requestId/messages` | Aucun | `200 {"messages":[Message]}` |
| `POST /contact-requests/:requestId/messages/read` | `{messageIds:[id,...]}` | `200 {"unreadMessages":nombre}` ; marque uniquement les messages reçus et explicitement listés |
| `POST /contact-requests/:requestId/messages` | `{text}` | `201 {"message":Message}` |
| `GET /contact-requests/:requestId/donor-info` | Aucun | `200 {"sharedInfo":SharedInfo ou null}` |
| `PUT /contact-requests/:requestId/donor-info` | `{alias,details,phone?,email?}` | Donneur seulement : `200 {"sharedInfo":SharedInfo}` |
| `DELETE /contact-requests/:requestId/donor-info` | Aucun | Donneur seulement : `200 {"sharedInfo":null}` |

`ContactRequest` inclut `listingTitle`, indépendant de la recherche et de la pagination des annonces. L'auteur voit le titre de sa propre annonce ; le demandeur ne le voit que si elle est publiée, dans le périmètre et issue d'un compte actif. Sinon il vaut `null`, notamment lors d'une suspension. `unreadMessages` compte les messages reçus non marqués comme lus pour le seul participant connecté ; il est à zéro pendant une pause ou après fermeture. La lecture par l'autre participant n'est pas révélée.

La lecture seule des messages ne les marque pas automatiquement : l'interface confirme les identifiants effectivement affichés avec `POST .../messages/read`, 200 identifiants maximum. Cette confirmation est soumise aux quotas de mutations ; un refus n'empêche pas la consultation. Un message reçu entre la consultation et cette confirmation reste non lu. Les marques sont supprimées avec les messages, le contact ou la participation. Aucune notification email ou externe n'est envoyée.

`Message` : `{id,text,own,createdAt}`. `SharedInfo` : `{alias,details,phone,email,updatedAt}` ; les coordonnées non partagées sont `null`.

- Une demande par demandeur/annonce, uniquement annonce publiée visible d'un autre compte. Pas de message ni de partage dans la demande initiale.
- **Seul le donneur destinataire** accepte/refuse une demande en attente. Le demandeur ne peut pas s'auto-accepter. Refus et fermeture définitifs, pas de relance de la même demande.
- Lecture/envoi de messages et lecture/partage d'informations seulement **après acceptation**, uniquement pour cette paire de participants. Pas d'accès par un tiers, même administrateur.
- Après acceptation, `sharedInfo` reste `null` tant que le donneur n'a rien partagé. Le `PUT` est un **partage volontaire pour cette seule demande**, jamais une copie de données du compte. Autre demandeur, même accepté : pas d'accès à ce partage.
- Alias 60 caractères, détails 500 ; pas de coordonnées, d'adresse précise ni de lien dans ces deux champs. Le donneur peut saisir volontairement un téléphone et/ou un email dans les champs dédiés, pour cette seule demande acceptée. Ils ne sont jamais repris du compte ni publiés dans l'annonce. L'interface doit préciser à qui ces informations seront partagées ; un nouveau partage remplace les valeurs précédentes.
- Chaque partie peut fermer un contact en attente ou accepté. Fermeture : messages et informations partagées effacés. Le donneur peut retirer seulement son partage sans fermer le contact.
- Conversation fermée, annonce retirée, départ du pilote ou suppression d'un participant : accès révoqué, données associées supprimées. Aucun lien avec la messagerie de Génération Liaison.

## Modération protégée

Créer un compte de modération par **commande locale uniquement**, pas par API publique :

```powershell
$env:ENTRAIDE_ADMIN_EMAIL = 'moderation@votre-domaine.fr'
$env:ENTRAIDE_ADMIN_PASSWORD = '<mot de passe fort, propre à cette application>'
npm run create-admin
Remove-Item Env:\ENTRAIDE_ADMIN_PASSWORD
Remove-Item Env:\ENTRAIDE_ADMIN_EMAIL
```

La commande refuse un email déjà enregistré : aucune promotion ni réinitialisation automatique. L'équipe se connecte via `/api/auth/login`, puis utilise son Bearer. Ces identifiants ne doivent jamais être ceux du site Génération Liaison. Le serveur ne consulte aucune liste d'administrateurs du site.

`GET /api/admin/accounts` permet uniquement aux administrateurs de ce service de consulter ses propres comptes : `{accounts:[{id,email,role,createdAt,participating,suspended}]}`, 200 résultats par page avec `?offset=200`. Aucun compte de Génération Liaison n'est inclus ; aucun mot de passe, jeton ou contenu privé n'est retourné.

`POST /api/admin/accounts/search` est également réservé aux administrateurs : `{"email":"fragment","offset":0}` recherche sans distinction de casse avant pagination, avec le même format de réponse. Le fragment est transmis dans le corps et non dans l'URL ; une chaîne vide liste tous les comptes. Un maximum de 254 caractères et un offset entier de 0 à 999999 sont acceptés.

`PATCH /api/admin/accounts/:id` avec `{"action":"suspend"}` ou `{"action":"reinstate"}` est réservé aux administrateurs de ce service et aux comptes membres ; les administrateurs ne peuvent être suspendus par cette route. La suspension révoque les sessions et codes, rend les annonces publiées de ce membre invisibles et les remet en attente ; les conversations et partages impliquant un membre suspendu sont indisponibles, sans suppression automatique. Après réactivation, les annonces exigent une nouvelle validation humaine et les anciens contacts acceptés redeviennent utilisables une fois les annonces republiées. Les décisions sont tracées 90 jours, sans mot de passe ni contenu de conversation.

Préfixe `/api/admin/local-exchange`. Session autonome valide **et rôle `admin`**, contrôle `requireAdmin`.

| Route | Corps | Réponse |
| --- | --- | --- |
| `GET /listings` | Aucun | `200 {"listings":[Listing]}` publiées et en attente, avec `revision` et `ownerSuspended` |
| `PATCH /listings/:id` | `{"action":"approve","revision":"…"}` | `200 {"listing":Listing}` publié |
| `PATCH /listings/:id` | `{"action":"remove"}` | `200 {"removed":true}` |
| `GET /reports` | Aucun | `200 {"reports":[Report]}`, ouverts en premier |
| `PATCH /reports/:id` | `{action:"resolve"\|"dismiss",note}` | `200 {"report":Report}` |

`Report` : `{id,listingId,listing,reason,status,note,createdAt,reviewedAt}`. `listing` est l'instantané signalé, sans `own` ; `listingId:null` après suppression. État `open|resolved|dismissed`. Note obligatoire ; traitement répété : `409`. Résoudre/classer ne retire **pas** l'annonce automatiquement : action `remove` séparée. Les identités du signalant/modérateur ne sont pas retournées ; traces administratives conservées dans cette base propre.

**L'acte `approve` signifie que l'équipe a lu et contrôlé tous les textes**, vérifié l'absence de données privées et confirmé don/troc sans paiement. La `revision` est celle reçue lors de la lecture : chaque modification, publication ou suspension du compte auteur la renouvelle, même si les textes reviennent à leur état antérieur. Une ancienne version entraîne `409` et impose de l'actualiser et de la contrôler à nouveau. L'API recontrôle les heuristiques de coordonnées lors de l'approbation. Pas d'auto-publication, même pour un administrateur ; il ne peut pas approuver sa propre annonce. Aucun délai de traitement promis.

## Limites, erreurs et sécurité

- Titres 100, descriptions/messages 1000, commune 80, motif/note/détails 500, alias 60 caractères. Texte brut, non vide. Commune : lettres, espaces, apostrophes, points/tirets.
- HTML/caractères de contrôle interdits. Emails, liens, suites téléphoniques et adresses postales usuelles rejetés. **Heuristiques non exhaustives** : noms, informations médicales ou coordonnées déguisées exigent vigilance et contrôle humain avant publication. Ne jamais annoncer une anonymisation automatique parfaite.
- L'interface doit afficher les textes via `textContent`, pas `innerHTML`.
- Corps limité à 16 Ko ; objets JSON uniquement, champs inconnus refusés.
- Listes publiques/privées/admin : 200 éléments/page, `?offset=200`, `400`, etc. (0–999999). Messages chronologiques, maximum 200 par conversation.
- Lecture annonces : 120 requêtes/5 min/IP. Inscription : 5 tentatives/heure/IP. Connexion/confirmation suppression : 20/15 min/IP et 10/15 min/email. IP/email des compteurs sont hachés avec un secret propre à cette base ; aucun IP brut conservé.
- Au plus quatre opérations simultanées de calcul de mot de passe par processus ; au-delà, réponse `503 authentication_busy` avec `Retry-After`, sans ajouter de tentative aux quotas. Cette limite ne remplace ni les quotas ni une protection contre les attaques distribuées.
- Mutations réussies : 120/heure/compte ; créations d'annonces 20/24 h et 5 présentes ; demandes 10/24 h ; signalements 10/24 h ; activations 10/24 h ; messages 30/heure/compte/conversation, 200/conversation. Quotas SQL transactionnels, conservés après redémarrage. Retrait (auteur ou modérateur), départ du pilote, fermeture et révocation d'informations restent possibles malgré les quotas.
- Pas de protection DDoS complète. Quotas IP basés sur le socket ; aucun `X-Forwarded-For` accepté. Derrière un proxy, appliquer aussi des limites au proxy : ses utilisateurs partageront le quota IP backend.
- Réponses sans cache, `nosniff`, interdiction d'encadrement, absence de référent. Aucun CORS `*`. Interface même origine par défaut ; `ENTRAIDE_ALLOWED_ORIGIN` permet une seule origine exacte. `ENTRAIDE_PUBLIC_ORIGIN` décrit l'origine d'un proxy. HTTPS obligatoire hors boucle locale ; écoute locale par défaut. La configuration HTTPS ne crée pas un serveur TLS : un proxy correctement configuré est requis.
- Toutes les erreurs API : `{"error":"message explicite","code":"code stable"}`. `400 invalid_input|invalid_id|invalid_json|private_data|city_outside_pilot`, `401 authentication_required|invalid_session|invalid_credentials`, `403 admin_required|owner_required|participation_required|self_moderation|origin_forbidden`, `404 not_found`, `405 method_not_allowed`, `409 account_exists|duplicate|self_contact|invalid_state|contact_not_accepted|city_outside_pilot`, `413 body_too_large`, `415 json_required`, `429 rate_limit|listing_limit|message_limit` avec `Retry-After`, `503 disabled|unavailable`. Quotas journaliers : `Retry-After` indicatif.
- Avant acceptation : lectures de conversation/informations `404` ; envoi/partage par une partie `409`. Tiers `404` (ou `403` sans participation pour une mutation).

## Conservation et exploitation

Transactions `BEGIN IMMEDIATE`, contraintes/clés étrangères et SQL paramétré. Aucun accès à une base extérieure. SQLite et dossier de données privés ; sauvegarder **uniquement cette base** et protéger les sauvegardes.

Pour créer une sauvegarde cohérente même si le service est en cours d'utilisation, depuis ce dossier :

```powershell
npm run backup -- C:\chemin\prive\sauvegarde-entraide.sqlite
```

Le dossier de destination doit déjà exister et être privé. La commande lit `ENTRAIDE_DATA_DIR` dans la configuration indépendante, refuse d'écraser un fichier existant et vérifie l'intégrité de la copie ainsi que ses clés étrangères. Elle supprime la copie créée en cas d'échec de ces contrôles et ne crée aucune base source manquante. Elle ne sauvegarde ni Génération Liaison, ni la configuration, ni les secrets d'envoi. La sauvegarde contient néanmoins des données personnelles et des condensats de session : la chiffrer, limiter son accès, vérifier les droits du fichier et définir sa durée de conservation. Sous Windows, `0o600` ne remplace pas la configuration des ACL du dossier. Aucune sauvegarde automatique ou distante n'est activée.

Une restauration d'un instantané ancien peut réintroduire des comptes suspendus, des données supprimées ou des sessions révoquées. Avant toute restauration, arrêter le service, préserver la base actuelle, choisir la procédure et rapprocher les suspensions, suppressions et autres changements ultérieurs ; révoquer toutes les sessions et codes dans la base restaurée avant toute remise en service. Les suppressions et délais de conservation s'appliquent aussi aux copies ; leur gestion et leur effacement restent à organiser. Ne pas restaurer une sauvegarde en production sans contrôle et validation.

Pour préparer une **copie hors service**, dans un nouveau dossier privé situé hors de l'application :

```powershell
npm run prepare-restore -- C:\chemin\prive\sauvegarde-entraide.sqlite C:\chemin\prive\nouvelle-preparation
```

La commande contrôle l'intégrité de la sauvegarde, crée `entraide.sqlite` dans ce nouveau dossier et y révoque toutes les sessions et tous les codes email. Elle ne modifie ni la sauvegarde ni la base active et refuse un dossier existant. **Ce n'est pas une restauration en production** : le rapprochement des suppressions, suspensions, changements et délais de conservation reste indispensable avant toute remise en service. Le dossier contient des données confidentielles ; le chiffrer et limiter ses accès, notamment avec les ACL sous Windows. Aucune sauvegarde distante ni politique de conservation n'est configurée par cette commande.

Suppression de compte après confirmation du mot de passe : compte, sessions, participation, annonces, demandes, messages, informations partagées et compteurs du compte supprimés ; signalements/audits conservés sans lien vers les comptes supprimés.

Signalements et audits conservés 90 jours, puis purgés au démarrage, aux mutations/tentatives d'authentification et par minuterie horaire pendant l'exécution. Sessions expirées et compteurs dépassant 24 h purgés également. Hors exécution, aucune purge ne tourne ; sauvegardes et effacement physique complet du support nécessitent une politique d'exploitation distincte.

Le réseau social et l'agenda restent annoncés **en préparation**, sans collecte de données ni API opérationnelle pour ces projets.

Validation exécutée : **11 tests d'intégration réussis**, comprenant consultation anonyme/authentifiée, consentement et révocation, modération, comptes/sessions, quotas, suppression et rétention, ainsi que lancement CLI dans une copie contenant uniquement les fichiers de ce service et persistance après redémarrage.
