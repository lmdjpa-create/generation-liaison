# Réseau indépendant : version locale en préparation

Cette première version fonctionne uniquement sur l'ordinateur qui l'exécute. Elle n'est pas un service en ligne : ne pas exposer le serveur via un proxy ou sur Internet.

Avec Node.js 24 ou supérieur, depuis la racine du dépôt :

```powershell
node reseau-independant\serveur.js
```

Ouvrir `http://127.0.0.1:3220/`. Le réseau possède sa propre base SQLite dans `reseau-independant\data\`, ignorée par Git, et ses propres comptes ; il n'utilise pas les comptes de Génération Liaison. Les jetons restent dans la mémoire de l'onglet. La connexion directe avec Génération Liaison n'est pas disponible.

On peut aussi définir `RESEAU_DATA_DIR` avec le chemin absolu d'un dossier existant : le serveur local, la promotion administrateur et la commande de sauvegarde utiliseront tous sa base `reseau.sqlite`. Si la variable est vide, relative, inexistante ou désigne un lien symbolique, l'ouverture échoue au lieu de créer une base ailleurs. Sans cette variable, l'emplacement local habituel reste inchangé.

Le fichier `reseau.sqlite` ne doit pas être un lien symbolique, même lorsque sa cible n'existe pas. Le dossier de données doit rester protégé contre les modifications par d'autres personnes ou processus.

La route locale `GET /health` vérifie que le serveur peut lire la table des paramètres : elle répond `200` ou `503` sans détail interne. Elle ne vérifie ni la persistance du disque, ni les sauvegardes, ni la connexion commune.

Pour un futur hébergement Linux, `RESEAU_REQUIRE_MOUNT=true` impose que `RESEAU_DATA_DIR` soit un point de montage actif avant toute ouverture ou sauvegarde de la base. L'option refuse les valeurs autres que `true` ou `false` et échoue hors Linux ; elle est désactivée par défaut pour les essais locaux. Ce contrôle ne prouve ni la persistance du disque ni le bon fonctionnement des sauvegardes.

L'option `RESEAU_REQUIRE_EXISTING_DB=true` empêche le serveur et la promotion administrateur de créer une nouvelle base : elle exige un dossier explicitement configuré et une base existante contenant les tables essentielles. Elle refuse les valeurs autres que `true` ou `false` et reste désactivée par défaut. Une première installation ou restauration devra préparer et vérifier sa base séparément avant son activation.

Pour une première installation uniquement, une future version déployée pourra initialiser une base vide avec `node reseau-independant\initialiser.js`. La commande exige `RESEAU_DATA_DIR` et `RESEAU_REQUIRE_MOUNT=true`, vérifie le montage Linux et refuse toute base ou tout fichier de journal SQLite existant. Elle contrôle l'intégrité de la base créée et refuse aussi une identité déjà configurée : l'identité affichée doit être conservée puis configurée pour les démarrages suivants. Ne pas l'utiliser pour restaurer des données ou pendant qu'un autre processus utilise le dossier. En cas d'échec après création du fichier, inspecter celui-ci avant toute nouvelle tentative.

Chaque base ouverte possède une identité aléatoire conservée dans ses sauvegardes. Une fois la bonne base préparée, `node reseau-independant\sauvegarde.js identite` affiche son identité sans modifier la base. Pour un futur hébergement, définir cette valeur dans `RESEAU_EXPECTED_DATABASE_ID` avec `RESEAU_REQUIRE_EXISTING_DB=true` : le serveur refusera une base absente, sans identité ou d'identité différente, avant de la modifier. La création d'une sauvegarde et la préparation d'une restauration vérifient également cette identité lorsque l'option est définie. Le contrôle ne détecte pas une sauvegarde ancienne de la même base et ne remplace ni les sauvegardes ni la vérification du disque.

Pour créer un administrateur local, créer d'abord son compte depuis la page, puis exécuter sur cet ordinateur :

```powershell
node reseau-independant\promouvoir-admin.js adresse@example.fr
```

L'administration valide ou retire les publications et traite les signalements. Les publications sont masquées jusqu'à validation. Un message peut relever de la vie locale ou des professionnels ; le fil d'accueil permet de filtrer ces deux catégories et de rechercher un mot, une commune ou un pseudo parmi tous les messages publiés, sans distinction d'accents. Les résultats s'affichent des plus récents aux plus anciens par groupes de 100, avec un bouton pour en afficher davantage. Les messages existants restent classés en vie locale. Une publication locale peut inclure une vidéo MP4 ou WebM de 20 Mo maximum : l'administrateur peut la visionner avant validation, puis elle apparaît dans le fil. Les fichiers sont stockés dans la base locale, sans transcodage ni vérification complète du contenu ; leur lecture dépend des codecs du navigateur. Les trois exemples vidéo fictifs muets restent disponibles séparément.

Dans le menu, le bouton « Votre compte du réseau » est replié par défaut ; il donne accès à la connexion et, une fois connecté, à la publication, au changement de mot de passe et à la déconnexion. Le changement demande le mot de passe actuel et déconnecte toutes les sessions. La récupération en cas d'oubli n'est pas disponible dans l'aperçu local.

Le filtre « Vie locale » présente un accès direct pour partager une nouvelle locale : il ouvre le compte du réseau et sélectionne cet espace. La connexion et la validation préalable par l'administration restent nécessaires. Le filtre de commune utilise le nom complet, sans distinction d'accents ni de majuscules, et peut être combiné avec la recherche du fil ; il est effacé en quittant « Vie locale ». Depuis une publication locale, le bouton « Voir les nouvelles de… » applique directement ce filtre sans effacer la recherche par mot-clé.

Le résumé du fil affiche l'espace, la commune et les mots recherchés, ainsi que le nombre de publications déjà affichées ; il ne s'agit pas du nombre total lorsqu'une page supplémentaire est disponible. « Effacer tous les filtres » revient au fil complet.

Le bouton « Partager une nouvelle » ouvre le formulaire du compte depuis le fil. Il sélectionne l'espace affiché si le formulaire est vide et conserve une saisie déjà commencée ; la connexion et la modération restent nécessaires.

Le formulaire propose un aperçu non publié du texte et du nom de la vidéo sélectionnée avant envoi. L'aperçu ne transfère aucun contenu ; la vidéo est vérifiée lors de son envoi et par l'administration.

Pour éviter qu'un autre utilisateur du même onglet voie une saisie non envoyée, le formulaire et le fichier sélectionné sont effacés à la déconnexion ou à l'expiration de la session. Si une saisie est présente, une confirmation est demandée avant une déconnexion volontaire ; les brouillons de service déjà enregistrés restent dans le compte.

Lorsqu'un message, une vidéo ou une annonce d'événement est en cours de saisie, le navigateur peut avertir avant de quitter ou recharger la page. Cet avertissement dépend du navigateur et ne sauvegarde pas la saisie.

Pendant l'envoi d'une nouvelle, le bouton est désactivé pour éviter les doublons et le résultat est affiché près du formulaire. Une modification du texte pendant l'envoi reste dans le formulaire.

« Mes publications », dans le compte du réseau, permet de suivre et de filtrer ses propres nouvelles et annonces d'événements : en attente, publiées ou retirées. La liste est accessible uniquement au compte auteur et peut être actualisée.

L'auteur peut aussi revoir sa vidéo en attente ou publiée depuis cette liste ; une vidéo en attente reste inaccessible aux autres membres. Une vidéo retirée n'est plus accessible, y compris à son auteur.

L'auteur peut retirer une publication en attente ou publiée après confirmation. Le retrait la rend indisponible publiquement et elle ne peut pas être republiée ; il ne supprime pas l'enregistrement de la base ni des sauvegardes.

Depuis cette liste, l'auteur peut reprendre le texte d'une nouvelle dans le formulaire et le modifier pour un nouvel envoi soumis à modération. Une saisie existante ne sera remplacée qu'après confirmation et une vidéo doit être sélectionnée à nouveau. Les annonces d'événements ne disposent pas de cette reprise.

L'encart « Événements » et la navigation « Agenda près de chez vous » ouvrent une page dédiée contenant l'agenda public ; un lien permet aussi de l'ouvrir dans un nouvel onglet. Aucune connexion à GitHub Pages n'est lancée avant l'ouverture de cette page. Les recherches effectuées dans l'agenda contactent les sources indiquées sur sa page ; si l'intégration est indisponible, le lien direct reste utilisable. Le service distinct de troc et de dons, ainsi que les annonces de services rémunérés entre voisins, restent en préparation : aucun dépôt, contact, paiement ou réservation n'est proposé depuis le réseau.

Un membre du réseau peut déposer une annonce d'événement depuis l'encart, avec une date et une heure de début facultative. Il peut vérifier un aperçu non publié avant l'envoi ; l'annonce reste privée jusqu'à validation par l'administration. Une fois validée, elle apparaît dans le fil et sur la page des événements du réseau, mais pas dans l'agenda public externe. Les mêmes règles de vérification éventuelle de l'adresse e-mail, de modération, de signalement et de limitation que pour les publications locales s'appliquent.

L'envoi d'une annonce d'événement évite les doublons et conserve les modifications faites pendant la requête ; un message indique le résultat.

Sur cette page, le filtre des annonces du réseau recherche le nom complet de la commune, sans distinction d'accents ni de majuscules. Il ne modifie pas les recherches dans l'agenda public intégré.

La rubrique « Services entre voisins » permet d'essayer la présentation d'une annonce proposée ou recherchée. Sans sauvegarde volontaire, le texte reste dans l'onglet et disparaît au rechargement. Une personne connectée au réseau local peut charger, enregistrer ou supprimer un seul brouillon privé : celui-ci est conservé dans la base locale et ses sauvegardes, accessible uniquement à son compte et effacé de l'interface à la déconnexion. Un changement simultané dans un autre onglet exige de recharger le brouillon pour éviter l'écrasement. Utiliser exclusivement des exemples fictifs : ne pas saisir de coordonnées ni de données personnelles. Le brouillon ne crée pas d'annonce et ne détermine pas les modalités de paiement futures.

Des emplacements publicitaires en préparation apparaissent au début du fil puis avant chaque publication suivant un groupe de dix. Ils ne diffusent aucune publicité et ne pratiquent aucun suivi.
Un lien en bas du fil permet de revenir au début des publications sans les recharger.

Les listes de modération affichent chacune au maximum 100 éléments, sans pagination. Les données restent locales, sans sauvegarde automatique. L'aperçu local ne propose ni vérification d'adresse e-mail, ni récupération du mot de passe, ni fédération de comptes, ni messagerie, ni suppression de compte ou de ses publications par leur auteur. Les contrôles de texte ne remplacent pas la modération humaine.

Les parcours de vérification d'e-mail et de récupération de mot de passe sont préparés et testés avec un expéditeur simulé. Aucun service d'envoi réel n'est configuré : les commandes correspondantes sont masquées dans l'aperçu local et aucun e-mail n'est envoyé. Une future intégration devra choisir et configurer un prestataire, imposer la vérification des adresses et contrôler l'envoi réel ; ces essais simulés ne suffisent pas à autoriser l'ouverture au public.

## Sauvegarde locale et préparation d'une restauration

Avec Node.js 24 ou supérieur, depuis la racine du dépôt, créer une sauvegarde dans un **nouveau fichier**, dans un dossier privé existant hors du dépôt :

```powershell
node reseau-independant\sauvegarde.js creer CHEMIN_DU_NOUVEAU_FICHIER
```

La sauvegarde SQLite inclut les comptes, publications et vidéos, même lorsque le serveur fonctionne. Son intégrité est contrôlée, mais elle n'est pas automatique. Elle contient des données confidentielles : choisir un emplacement protégé, chiffrer et conserver une copie hors de la machine ou du disque d'origine. Les droits de fichier dépendent du système d'exploitation ; sur Windows, configurer les autorisations du dossier.

Pour contrôler une restauration sans remplacer la base active, préparer une copie dans un **nouveau dossier** hors du dépôt :

```powershell
node reseau-independant\sauvegarde.js preparer-restauration CHEMIN_DE_SAUVEGARDE CHEMIN_DU_NOUVEAU_DOSSIER
```

La copie `reseau.sqlite` est vérifiée ; ses sessions et codes sont révoqués. La base active et la sauvegarde restent intactes. Avant toute restauration réelle, arrêter les écritures, comparer les changements depuis la sauvegarde et définir une procédure de remplacement et de retour arrière. Une copie préparée ne constitue pas à elle seule une restauration en production.

Un essai automatisé local redémarre le réseau sur une copie préparée avec des données fictives : il vérifie la reconnexion, les annonces, le brouillon privé et une vidéo en attente, ainsi que le refus des anciennes sessions. Il ne remplace pas un essai sur l'hébergement de production.

L'aperçu précédent reste ouvert sans être rechargé : son serveur utilise encore les anciens fichiers `application.html`, `application.js` et `application.css`. Un nouveau lancement sert les fichiers `application-v2` ; les deux versions sont conservées pour ne pas interrompre une éventuelle saisie.

Une ouverture en ligne nécessite notamment un hébergement indépendant, un stockage persistant et des sauvegardes testées en conditions de production, une origine HTTPS, des quotas adaptés au proxy, une vérification d'e-mail, des procédures de récupération et de modération, une politique de confidentialité et une vérification de sécurité. Ces éléments ne sont pas encore prêts pour la production. Ne pas utiliser cette version pour de vraies données personnelles.

## Préparation Render

Le Blueprint distinct `reseau-independant\render.yaml` décrit un service payant séparé, avec disque monté sur `/var/data` et déploiement automatique désactivé. Le service `reseau-social-independant` a été créé sur Render avec un disque de 1 Go ; la maintenance Render a été désactivée manuellement le 7 décembre 2026. Le Blueprint prévoit toujours son activation : une synchronisation future peut la réactiver. Le montage `/var/data` a été observé, mais sa persistance après redémarrage n'a pas été vérifiée. Aucune base n'y a été installée.

Le démarrage utilise exclusivement `maintenance.js` : seule la route `/health` répond normalement et les autres routes restent indisponibles, même si la maintenance Render est désactivée. Le serveur local n'est pas démarré par ce Blueprint ; `RESEAU_DATA_DIR` prévoit `/var/data`, `RESEAU_REQUIRE_MOUNT=true` imposera un montage actif et `RESEAU_REQUIRE_EXISTING_DB=true` exigera une base existante à son ouverture. Le serveur de maintenance n'ouvre pas la base et ne vérifie donc ni le montage ni la base. Il faudra encore vérifier la persistance et les sauvegardes avant toute utilisation réelle.

Le service et le disque entraînent des frais, auxquels peuvent s'ajouter des frais de trafic. Les futurs changements du Blueprint peuvent être synchronisés automatiquement et modifier les coûts : vérifier chaque changement avant publication. Le repère DNS TXT actuel ne rend pas le sous-domaine accessible ; ne pas le modifier ni ajouter de domaine personnalisé avant de disposer d'une destination configurée.

Ce fichier ne rend pas l'application prête à être mise en ligne : il reste à adapter et sécuriser l'accès derrière le proxy, configurer le stockage persistant et les sauvegardes vérifiées, sécuriser les comptes et les vidéos, puis tester le déploiement avant d'ouvrir le service.

## Connexion avec Génération Liaison : objectif non encore disponible

L'objectif est que les personnes déjà connectées à Génération Liaison, quel que soit leur type de compte, puissent accéder au réseau sans ressaisir leurs identifiants. Cela ne signifie pas connecter une personne qui n'a pas de session valide, ni rendre ses publications ou son profil principal publics.

Cette connexion automatique n'est pas encore implémentée. Le site principal utilise ses propres sessions et ne fournit pas actuellement de fournisseur OpenID Connect. Il faut d'abord une autorité d'identité standard réellement configurée et reliée à ces comptes, puis un raccordement sécurisé au réseau ; la version locale conserve ses comptes séparés en attendant.

L'option retenue est de préparer cette autorité sur l'hébergement de Génération Liaison, sans commander ni créer de service à ce stade. Une piste à étudier est la bibliothèque Node.js [oidc-provider](https://github.com/panva/node-oidc-provider) : elle fournit le protocole mais nécessite notamment un stockage persistant, le raccordement aux comptes et une interface d'authentification. Elle n'est ni installée ni configurée ici. Son raccordement aux sessions existantes, ses besoins et ses coûts restent à déterminer avant toute activation.

Un essai isolé en mémoire utilise le service d'authentification existant avec des comptes fictifs des cinq rôles, avec ou sans e-mail. Il vérifie un échange OpenID Connect avec code et PKCE, le refus d'un code rejoué et celui d'une nouvelle connexion avec une session source expirée, révoquée ou désactivée. Il simule aussi une session réseau contrôlée à chaque accès : une session source expirée ou révoquée est refusée, et une panne temporaire de l'autorité bloque l'accès sans effacer la session simulée.

Cet essai n'utilise ni comptes réels ni serveurs déployés ; le réseau et ses sessions y sont simulés, et son stockage, ses clés et ses interactions de test ne conviennent pas à la production. Il ne valide pas le raccordement au navigateur et au réseau réels ni leur gestion de la révocation.

Le raccordement devra notamment préserver les restrictions des comptes source, utiliser une identité opaque et une session propre au réseau, empêcher le transfert des mots de passe et des jetons du site, ne pas attribuer automatiquement les droits d'administration du réseau et gérer l'expiration ou la révocation de la session source. Il ne faut pas fusionner automatiquement les comptes existants sur la seule base d'une adresse e-mail. La politique de raccordement, les données partagées et les conditions d'information des personnes devront être définies avant activation. Les principes et limites du projet voisin sont décrits dans `entraide-independante\FEDERATION.md` ; ils ne constituent pas une connexion opérationnelle pour le réseau.
