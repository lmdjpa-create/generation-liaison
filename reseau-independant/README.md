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

L'administration valide ou retire les publications et traite les signalements. Les publications sont masquées jusqu'à validation. Un message peut relever de la vie locale ou des professionnels ; le fil d'accueil permet de filtrer ces deux catégories et de rechercher un mot, une commune ou un pseudo parmi tous les messages publiés, sans distinction d'accents. Les résultats s'affichent par défaut des plus récents aux plus anciens, par groupes de 100 avec un bouton pour en afficher davantage. Les messages existants restent classés en vie locale. Une nouvelle peut inclure une photo JPEG, PNG ou WebP, ou une vidéo MP4 ou WebM, de 20 Mo maximum : l'auteur et l'administrateur peuvent la voir avant validation, puis elle apparaît dans le fil. Un seul fichier peut être joint par nouvelle. Le réseau ne dispose pas encore de profils d'associations. Les fichiers sont stockés dans la base locale et ses sauvegardes, sans suppression des métadonnées ni transcodage ; seule leur signature est vérifiée, pas leur contenu complet. Leur lecture dépend du navigateur. Les trois exemples vidéo fictifs muets restent disponibles séparément.

Près du choix d'une photo de profil, d'une photo ou d'une vidéo pour une nouvelle ou un événement, les formulaires indiquent que les métadonnées éventuellement présentes, notamment la date ou la localisation, sont conservées et accessibles à l'administration puis peuvent devenir publiques après validation.

Le fil présente les nouvelles dans des encarts séparés aux couleurs douces, avant l'agenda et les exemples vidéo. Les couleurs servent uniquement de repères visuels et n'indiquent pas la nature ou l'état d'une publication. Un raccourci permet d'aller directement à l'agenda et aux services sans parcourir le fil, qui reste intact. Les boutons « Toutes les nouvelles », « Personnes suivies », « Près de chez vous » et « Professionnels » permettent de choisir un espace. « Près de chez vous » ouvre la vie locale : la commune est choisie par la personne, sans géolocalisation automatique. La recherche, le type et le tri sont disponibles sous « Rechercher ou filtrer les nouvelles » ; les filtres actifs restent indiqués une fois ce panneau refermé. Le compte, la recherche et les autres rubriques disposent aussi de cases colorées distinctes ; les rubriques restent regroupées dans le menu repliable. Il n'y a pas de recommandation personnalisée ni de chargement automatique de pages supplémentaires.

Le filtre « Format ou sujet » permet de retrouver les nouvelles avec photo, avec vidéo, les événements, les services entre voisins ou les messages de troc et de dons. Il se combine aux autres critères avant la pagination ; un événement avec photo ou vidéo apparaît dans chacun des filtres correspondants. Si aucun résultat ne correspond, un bouton permet de retirer seulement ce filtre et de conserver les autres. Le sujet « Service entre voisins » ou « Troc ou don » est choisi lors de la rédaction, sans classification automatique des anciennes publications. Les nouvelles restent soumises à validation avant d'apparaître dans le fil.

Si le chargement du fil échoue, un bouton permet de réessayer sans modifier les filtres appliqués. Lorsqu'une page supplémentaire échoue, le bouton « Afficher plus de publications » reste disponible pour la redemander. Si la publication servant de repère a été retirée entre-temps, le fil se recharge avec les mêmes filtres pour éviter une pagination incohérente.

Quand une recherche ne donne aucun résultat, des boutons permettent de retirer séparément le mot recherché, la commune, le type ou le format appliqué, sans réinitialiser les autres critères. Une nouvelle saisie non encore appliquée dans les champs de recherche ou de commune est conservée.

Lorsqu'un fil général, local ou professionnel est vide, un raccourci propose de préparer une nouvelle ; il conserve une saisie déjà commencée et ne publie rien automatiquement.

Pour limiter les téléchargements inutiles sur mobile, les photos du fil sont chargées à l'approche de l'écran et les vidéos ne sont pas préchargées ; leur chargement reste géré par le navigateur. Un message indique lorsqu'une photo ou une vidéo ne peut pas être affichée sur l'appareil.

Lorsqu'une personne rédige une nouvelle, un compteur indique la place utilisée sur les 500 caractères autorisés ; certains émojis comptent pour plusieurs caractères, conformément à la limite du navigateur.

La description d'une annonce d'événement dispose du même compteur. Il est remis à zéro après un envoi sans modification ou à la déconnexion ; une saisie modifiée pendant l'envoi reste intacte.

Pour les services entre voisins, un compteur indique la longueur du texte complet qui serait préparé pour le fil, titre et mention « Service proposé » ou « Service recherché » compris. Si ce texte dépasse la limite du fil, le nombre de caractères à retirer est indiqué ; l'aperçu et le brouillon privé restent disponibles.

Le formulaire propose aussi des idées de questions entre générations. En choisir une la copie dans le message sans l'envoyer ; le remplacement d'un texte déjà saisi demande confirmation. Une option permet de l'ajouter à la suite sans écraser le texte : si l'ensemble dépasse 500 caractères, rien n'est ajouté et le nombre de caractères à retirer est indiqué. Comme toute nouvelle du fil, elle devient publique seulement après envoi et validation, sans coordonnées ni données personnelles.

Depuis les formulaires de nouvelle et d'événement, « Suivre mes publications » ouvre le suivi privé du compte et conserve la saisie et le filtre d'état choisis. Le suivi est actualisé ; aucun message n'est envoyé par ce raccourci.

Si le chargement d'une page supplémentaire du suivi échoue, les publications déjà affichées restent visibles et le même bouton permet de réessayer. Si une publication change d'état pendant la pagination, la liste est actualisée avec le même filtre. Une erreur de rechargement est signalée sans prétendre que l'actualisation a réussi.

Dans le suivi, les actions de reprise, d'affichage des médias et de retrait précisent la publication concernée aux lecteurs d'écran.

Dans le suivi et la modération, un message signale aussi les photos et vidéos privées illisibles sur l'appareil. Le bouton d'affichage permet de réessayer sans actualiser la liste.

Chaque compte peut envoyer une photo de profil JPEG, PNG ou WebP de 5 Mo maximum. Elle est visible par son propriétaire et l'administration avant validation ; une fois validée, elle apparaît avec les publications visibles de ce compte, y compris les anciennes. Lors d'un remplacement, l'ancienne photo reste visible jusqu'à validation de la nouvelle. Le membre peut supprimer les deux ; l'administration peut refuser ou retirer une photo. Les fichiers et leurs métadonnées sont conservés dans la base locale et ses sauvegardes ; seule leur signature est vérifiée. Sans photo validée, le fil affiche une initiale décorative issue du pseudo.

Un membre connecté peut suivre le compte auteur d'une publication validée et retrouver ses publications validées dans « Personnes suivies ». Le suivi concerne le compte même si le pseudo change ; il reste privé et ne déclenche aucune notification. La rubrique du compte permet de se désabonner même si la personne n'a plus de publication visible. La connexion et, si elle est activée, la vérification de l'adresse e-mail sont nécessaires pour suivre un compte.

Une nouvelle, avec ou sans média, peut aussi indiquer un lien source HTTPS facultatif. L'auteur et l'administration peuvent voir l'adresse complète avant validation ; elle n'apparaît dans le fil qu'après validation et disparaît si la publication est retirée. Le lien s'ouvre dans un nouvel onglet sans transmettre l'adresse de la page précédente. Ne pas saisir de lien personnel ou de connexion : le contrôle du format ne prouve pas la sûreté du site et ne remplace pas la vérification humaine.

Avant l'envoi d'une nouvelle, l'aperçu affiche aussi la photo ou la vidéo sélectionnée, directement dans le navigateur et sans envoi au serveur. Un message prévient si le navigateur ne peut pas lire le fichier ; cela ne permet pas de déterminer à lui seul si le fichier est défectueux ou incompatible avec l'appareil. Un bouton permet de retirer ce fichier sans effacer le texte ni le lien ; il ne peut pas annuler un envoi déjà commencé. La lecture dépend du navigateur ; l'aperçu ne garantit pas que le fichier sera accepté ou publié.

Dans le menu, le bouton « Votre compte du réseau » est replié par défaut ; il donne accès à la connexion et, une fois connecté, à la publication, au changement de mot de passe et à la déconnexion. Le changement demande le mot de passe actuel et déconnecte toutes les sessions. La récupération en cas d'oubli n'est pas disponible dans l'aperçu local.

Pendant une inscription ou une connexion, les champs et boutons du compte sont temporairement désactivés pour éviter les demandes simultanées ; ils sont réactivés en cas d'erreur, sans effacer la saisie.

Le filtre « Vie locale » présente un accès direct pour partager une nouvelle locale : il ouvre le compte du réseau et sélectionne cet espace. Si une nouvelle professionnelle est déjà en cours, le changement d'espace demande confirmation ; en cas de refus, la saisie et son aperçu restent inchangés. La connexion et la validation préalable par l'administration restent nécessaires. Le filtre de commune utilise le nom complet, sans distinction d'accents ni de majuscules, et peut être combiné avec la recherche du fil ; il est effacé en quittant « Vie locale ». Depuis une publication locale, le bouton « Voir les nouvelles de… » applique directement ce filtre sans effacer la recherche par mot-clé.

Un type de sortie ou de nouvelle peut être choisi lors de l'envoi d'une nouvelle ou d'un événement. Le menu du fil combine ce type avec les autres filtres avant la pagination ; un menu distinct filtre aussi les annonces locales sur la page des événements, sans agir sur l'agenda externe. Les publications existantes restent sans type : elles apparaissent dans « Toutes les publications » ou « Type non précisé », sans catégorie inventée. L'auteur et la modération voient le type avant validation ; la reprise d'un texte conserve son type.

Le fil et la liste des événements locaux permettent de trier par date d'envoi, les plus récentes ou les plus anciennes en premier. Sur la page des événements, on peut aussi trier par date de sortie croissante ou décroissante : les dates passées restent visibles, et l'heure de début n'est pas prise en compte. Les annonces envoyées le plus récemment restent affichées par défaut. Le tri s'applique avant la pagination et se combine aux filtres ; il ne concerne pas l'agenda externe. Sur le fil, « Réinitialiser les filtres et le tri » rétablit l'affichage par défaut.

Le résumé du fil affiche l'espace, la commune et les mots recherchés, ainsi que le nombre de publications déjà affichées ; il ne s'agit pas du nombre total lorsqu'une page supplémentaire est disponible. La réinitialisation revient au fil complet.

Le bouton « Partager une nouvelle » ouvre le formulaire du compte depuis le fil. Il sélectionne l'espace affiché si le formulaire est vide et conserve une saisie déjà commencée ; la connexion et la modération restent nécessaires.

Le formulaire propose un aperçu non publié du texte et du nom du fichier sélectionné avant envoi. L'aperçu ne transfère aucun contenu ; le fichier est vérifié lors de son envoi et par l'administration.

Pour éviter qu'un autre utilisateur du même onglet voie une saisie non envoyée, le formulaire et le fichier sélectionné sont effacés à la déconnexion ou à l'expiration de la session. Si une saisie est présente, une confirmation est demandée avant une déconnexion volontaire ; les brouillons de service déjà enregistrés restent dans le compte.

Lorsqu'un message, une vidéo, une annonce d'événement ou un service non enregistré est en cours de saisie, le navigateur peut avertir avant de quitter ou recharger la page, même sans connexion pour les services. Un brouillon de service enregistré et inchangé ne déclenche pas cet avertissement. Celui-ci dépend du navigateur et ne sauvegarde pas la saisie.

Pendant l'envoi d'une nouvelle, le bouton est désactivé pour éviter les doublons et le résultat est affiché près du formulaire. Si la saisie est modifiée pendant l'envoi d'une nouvelle ou d'un événement, elle reste intacte, ainsi que son nouvel aperçu éventuel.

Si la réponse à un envoi est perdue, illisible ou signale une erreur du serveur, son résultat peut être inconnu. La saisie est conservée et un message invite à vérifier le suivi des publications sans filtre d'état avant de renvoyer.

Si la session change pendant l'envoi d'une nouvelle ou d'un événement, le compte suivant peut envoyer à son tour : une réponse tardive ne modifie pas sa saisie, ses messages ni l'état de son envoi. Un envoi déjà accepté par le serveur reste toutefois effectué.

« Mes publications », dans le compte du réseau, permet de suivre et de filtrer ses propres nouvelles et annonces d'événements : en attente, publiées ou retirées. La liste indique la date d'envoi et le lien proposé, s'il y en a un. Un compteur précise le nombre affiché et signale les pages supplémentaires, sans le présenter comme un total. Elle est accessible uniquement au compte auteur et peut être actualisée.

Lorsqu'un état est choisi, « Voir toutes mes publications » retire ce filtre sans modifier les saisies en cours, même si des résultats sont déjà affichés.

Dans le fil du réseau, un membre connecté peut aimer une publication validée avec le cœur ou l'ajouter à ses favoris, puis annuler ces actions. Le nombre de « J'aime » est visible dans le fil, sans afficher l'identité des membres. Les favoris sont privés et se retrouvent dans « Mes favoris », avec pagination. Les annonces retirées ne sont plus affichées dans le fil ni dans les favoris. Ces actions sont propres au compte du réseau local ; elles ne sont pas proposées sur l'agenda externe ni sur la page séparée des événements, qui indique comment retourner au fil. Il peut être nécessaire de se reconnecter après avoir changé de page.

Pour les lecteurs d'écran, les actions « J'aime », favoris et signalement précisent le pseudo et un extrait de la publication concernée, y compris lorsque plusieurs nouvelles apparaissent dans le fil.

L'auteur peut aussi revoir sa photo ou sa vidéo en attente ou publiée depuis cette liste ; un média en attente reste inaccessible aux autres membres. Un média retiré n'est plus accessible, y compris à son auteur.

L'auteur peut retirer une publication en attente ou publiée après confirmation. Le retrait la rend indisponible publiquement et elle ne peut pas être republiée ; il ne supprime pas l'enregistrement de la base ni des sauvegardes. Une confirmation reste affichée après actualisation du suivi, y compris si celle-ci échoue après le retrait. Si le bouton de retrait avait le focus, celui-ci est replacé sur le filtre pour éviter de le perdre lors de l'actualisation.

Depuis cette liste, l'auteur peut reprendre le texte et le lien source d'une nouvelle dans le formulaire et les modifier pour un nouvel envoi soumis à modération. Une saisie existante ne sera remplacée qu'après confirmation et une photo ou vidéo doit être sélectionnée à nouveau. Les annonces d'événements ne disposent pas de cette reprise.

L'encart « Événements » et la navigation « Agenda près de chez vous » ouvrent une page dédiée contenant l'agenda public ; un lien permet aussi de l'ouvrir dans un nouvel onglet. Aucune connexion à GitHub Pages n'est lancée avant l'ouverture de cette page. Les recherches effectuées dans l'agenda contactent les sources indiquées sur sa page ; si l'intégration est indisponible, le lien direct reste utilisable. Les messages de troc et de dons peuvent être rédigés pour le fil, mais le service distinct de troc et de dons reste en préparation : aucun contact, paiement ou réservation n'est proposé depuis le réseau.

Un membre du réseau peut déposer une annonce d'événement depuis l'encart, avec une date et une heure de début facultative. Il peut vérifier un aperçu non publié avant l'envoi, où la date apparaît au format jour/mois/année ; l'annonce reste privée jusqu'à validation par l'administration. Une fois validée, elle apparaît dans le fil et sur la page des événements du réseau, mais pas dans l'agenda public externe. Les mêmes règles de vérification éventuelle de l'adresse e-mail, de modération, de signalement et de limitation que pour les publications locales s'appliquent.

L'annonce peut comporter une photo JPEG, PNG ou WebP ou une vidéo MP4 ou WebM (un fichier de 20 Mo maximum). Le fichier et l'annonce sont envoyés ensemble et restent privés pour l'auteur et l'administration jusqu'à validation. L'auteur et la modération peuvent les consulter avant publication ; après validation, le média apparaît dans le fil et sur la page des événements. Le retrait de l'annonce rend aussi le média inaccessible.

L'annonce peut comporter un lien HTTPS facultatif vers l'événement. L'administration voit l'adresse complète avant validation ; une fois l'annonce validée, le lien apparaît dans le fil et la page des événements, et disparaît de ces listes si elle est retirée. L'ouverture se fait dans un nouvel onglet sans transmettre l'adresse de la page précédente. Ne pas saisir de lien personnel ou de connexion : le contrôle de format ne prouve ni l'identité de l'organisateur ni la sûreté du site, qui doivent être examinées lors de la modération.

L'envoi d'une annonce d'événement évite les doublons et conserve les modifications faites pendant la requête ; un message indique le résultat.

Sur cette page, la recherche des annonces du réseau combine un mot-clé (titre, description ou pseudo) et le nom complet de la commune, sans distinction d'accents ni de majuscules. Elle ne modifie pas les recherches dans l'agenda public intégré.

Chaque annonce d'événement affiche sa date de sortie au format jour/mois/année, y compris dans sa ligne de date générée lorsque celle-ci correspond à la date de l'annonce. Cette présentation s'applique aussi au fil, aux favoris, aux publications de l'auteur, à la modération et aux signalements. Le texte enregistré et la description restent inchangés. La liste des événements locaux peut aussi être filtrée à partir d'une date de sortie, jusqu'à une date de sortie ou entre deux dates incluses. « À venir dès aujourd'hui » choisit la date locale de l'appareil au moment du clic et retire la date de fin : toute la journée est incluse, même pour un événement déjà commencé. La date ne s'actualise pas automatiquement à minuit. « Toutes les dates » retire uniquement ces limites ; les autres filtres et le tri restent en place. Sans limites, les sorties passées restent visibles. Ce filtre ne s'applique pas à l'agenda externe.

Un résumé rappelle les critères et le tri choisis pour les annonces locales, ainsi que le nombre déjà affiché ; il ne s'agit pas d'un total lorsque d'autres annonces sont disponibles. Le bouton de réinitialisation remet tous ces choix à leur valeur initiale, sans modifier l'agenda externe.

Un bouton sous les résultats permet de revenir au début des annonces sans changer les filtres ni recharger la liste.

En cas d'échec temporaire du chargement, un bouton permet de réessayer avec les critères déjà appliqués. Si le chargement de la suite échoue, les annonces déjà affichées restent visibles ; si le curseur n'est plus valide, la recherche reprend au début.

« Préparer le lien de cette recherche » fournit une adresse à copier contenant les critères appliqués, sans jeton ni données de compte. Le bouton de copie utilise le presse-papiers uniquement sur demande ; s'il est indisponible ou refusé, le lien reste sélectionnable pour une copie manuelle. « Fermer le lien » le masque sans modifier la recherche ni effacer le presse-papiers. Si une copie se termine après la fermeture ou un changement de recherche, un message précise qu'elle concerne le lien fermé ou remplacé. Ne pas y inclure de mots-clés confidentiels : toute personne possédant le lien pourra les lire. Dans la version locale, l'adresse fonctionne uniquement sur le même appareil tant que le serveur local est lancé ; elle n'ouvre pas le réseau sur un autre appareil. Le lien restaure les filtres, mais pas les annonces privées ni une page de résultats déjà chargée.

La rubrique « Services entre voisins » permet de préparer une proposition ou une recherche et de la recopier volontairement dans le formulaire d'une nouvelle locale. La copie ne soumet rien : la personne doit confirmer son pseudo et envoyer la nouvelle à la modération. La saisie initiale et le brouillon enregistré restent inchangés ; une nouvelle déjà en cours n'est remplacée qu'après confirmation. Le titre et la description réunis doivent tenir dans les 500 caractères du fil. Sans sauvegarde volontaire, la saisie reste dans l'onglet et disparaît au rechargement. Une personne connectée au réseau local peut charger, enregistrer ou supprimer un seul brouillon privé : celui-ci est conservé dans la base locale et ses sauvegardes, accessible uniquement à son compte et effacé de l'interface à la déconnexion. Un changement simultané dans un autre onglet exige de recharger le brouillon pour éviter l'écrasement. Utiliser exclusivement des exemples fictifs : ne pas saisir de coordonnées ni de données personnelles. Le brouillon ne crée pas d'annonce et ne détermine pas les modalités de paiement futures.

La confirmation de suppression précise si la saisie locale et son aperçu seront effacés ou, s'ils ont été modifiés, conservés. Elle rappelle que des copies peuvent subsister dans les sauvegardes. Le bouton d'effacement de la saisie et de l'aperçu demande confirmation pour une saisie non enregistrée et ne supprime pas le brouillon enregistré.

L'aperçu d'un service se masque dès qu'un champ change ; il faut le rouvrir pour afficher la saisie actuelle.

Après chargement du brouillon, un message distingue les modifications non enregistrées de la saisie correspondant au brouillon sauvegardé.

Pendant le chargement, l'enregistrement ou la suppression du brouillon, un message indique l'opération en cours ; son résultat ou une erreur est ensuite affiché.

Des emplacements publicitaires en préparation apparaissent avant chaque publication suivant un groupe de dix. Ils ne diffusent aucune publicité et ne pratiquent aucun suivi.
Un lien en bas du fil permet de revenir au début des publications sans les recharger.

Les listes de modération affichent les publications et les signalements par groupes de 100, avec un bouton pour en afficher davantage dans chaque liste. Les publications en attente apparaissent en premier et les signalements les plus anciens en premier. Si un élément servant de repère est modifié entre deux pages, actualiser la modération avant de continuer. Les données restent locales, sans sauvegarde automatique. L'aperçu local ne propose ni vérification d'adresse e-mail, ni récupération du mot de passe, ni fédération de comptes, ni messagerie, ni suppression de compte ou de ses publications par leur auteur. Les contrôles de texte ne remplacent pas la modération humaine.

Si plusieurs actualisations de la modération se chevauchent, seule la plus récente met à jour les listes ; une ancienne réponse ou erreur ne les remplace pas.

Si une action de modération ou le chargement d'un média privé se termine après un changement de session, sa réponse ne modifie pas les messages du compte suivant. Une action déjà acceptée par le serveur reste toutefois effectuée.

Un signalement reste rattaché à la session qui l'a envoyé : une réponse tardive ne modifie pas le message d'un autre compte, mais ne peut pas annuler un signalement déjà transmis.

Après le retrait d'une publication, un changement de session interrompt aussi les actualisations associées à l'ancien compte. Le retrait déjà accepté reste effectué.

Les parcours de vérification d'e-mail et de récupération de mot de passe sont préparés et testés avec un expéditeur simulé. Par défaut, aucun service d'envoi réel n'est configuré : les commandes correspondantes sont masquées dans l'aperçu local et aucun e-mail n'est envoyé. Avant une utilisation réelle, il faudra choisir et configurer un prestataire, imposer la vérification des adresses et contrôler l'envoi réel ; ces essais simulés ne suffisent pas à autoriser l'ouverture au public.

Une intégration facultative de Resend, déjà utilisée par le service d'entraide, est préparée mais désactivée par défaut. Pour un essai local volontaire, configurer `RESEAU_RESEND_API_KEY` et `RESEAU_MAIL_FROM` ; `RESEAU_EMAIL_VERIFICATION_REQUIRED=true` impose alors la vérification avant publication ou modération. La configuration incomplète ou invalide empêche le démarrage. L'envoi transmet l'adresse du destinataire et le code à Resend : choisir un expéditeur vérifié et examiner les conditions de confidentialité avant de l'activer. Ne jamais placer la clé dans le dépôt. Les essais automatisés simulent le transport et n'envoient aucun e-mail ; ils ne prouvent ni la délivrabilité ni la préparation à une ouverture publique.

Si la session change pendant l'envoi ou la vérification d'un code, une réponse tardive ne modifie pas les messages ou les contrôles du nouveau compte. Une session réellement expirée reste déconnectée.

La déconnexion et le changement de mot de passe évitent aussi les doubles demandes et ignorent les réponses arrivant après un changement de session.

Après la connexion, le chargement du fil et de la modération ne bloque pas une connexion ultérieure ; une erreur tardive de ce chargement ne remplace pas le message d'une autre session.

Lorsque l'envoi est configuré, la récupération est accessible dès l'ouverture de la page, sans connexion préalable. Une saisie modifiée pendant une demande ou une réinitialisation est conservée ; une réponse reçue après un changement de session ne modifie pas le nouveau compte.

Les codes expirent après 15 minutes et un nouveau code remplace le précédent. Le collage accepte un code complet entouré d'espaces ou de retours à la ligne.

Sur cet onglet, l'envoi et l'utilisation d'un même type de code ne peuvent pas être lancés simultanément ; un message indique l'opération en cours. Cela n'empêche pas une demande depuis un autre appareil ou un autre onglet.

## Sauvegarde locale et préparation d'une restauration

Avec Node.js 24 ou supérieur, depuis la racine du dépôt, créer une sauvegarde dans un **nouveau fichier**, dans un dossier privé existant hors du dépôt :

```powershell
node reseau-independant\sauvegarde.js creer CHEMIN_DU_NOUVEAU_FICHIER
```

La sauvegarde SQLite inclut les comptes, publications, médias, mentions « J'aime » et favoris, même lorsque le serveur fonctionne. Son intégrité est contrôlée, mais elle n'est pas automatique. Elle contient des données confidentielles : choisir un emplacement protégé, chiffrer et conserver une copie hors de la machine ou du disque d'origine. Les droits de fichier dépendent du système d'exploitation ; sur Windows, configurer les autorisations du dossier.

Pour contrôler une restauration sans remplacer la base active, préparer une copie dans un **nouveau dossier** hors du dépôt :

```powershell
node reseau-independant\sauvegarde.js preparer-restauration CHEMIN_DE_SAUVEGARDE CHEMIN_DU_NOUVEAU_DOSSIER
```

La copie `reseau.sqlite` est vérifiée ; ses sessions et codes sont révoqués. La base active et la sauvegarde restent intactes. Avant toute restauration réelle, arrêter les écritures, comparer les changements depuis la sauvegarde et définir une procédure de remplacement et de retour arrière. Une copie préparée ne constitue pas à elle seule une restauration en production.

Un essai automatisé local redémarre le réseau sur une copie préparée avec des données fictives : il vérifie la reconnexion, les annonces, le brouillon privé et une vidéo en attente, ainsi que le refus des anciennes sessions. Il ne remplace pas un essai sur l'hébergement de production.

L'aperçu précédent reste ouvert sans être rechargé : son serveur utilise encore les anciens fichiers `application.html`, `application.js` et `application.css`. Un nouveau lancement sert les fichiers `application-v2` ; les deux versions sont conservées pour ne pas interrompre une éventuelle saisie.

Une ouverture en ligne nécessite notamment un hébergement indépendant, un stockage persistant et des sauvegardes testées en conditions de production, une origine HTTPS, des quotas adaptés au proxy, une vérification d'e-mail, des procédures de récupération et de modération, une politique de confidentialité et une vérification de sécurité. Ces éléments ne sont pas encore prêts pour la production. Ne pas utiliser cette version pour de vraies données personnelles.

## Préparation Render

Le Blueprint distinct `reseau-independant\render.yaml` décrit un service payant séparé, avec disque monté sur `/var/data`, déploiement automatique désactivé et `maintenanceMode.enabled: true`. Le service `reseau-social-independant` a été créé sur Render avec un disque de 1 Go. Une note historique indiquait que la maintenance Render avait été désactivée manuellement le 7 décembre 2026 ; l'état actuel du tableau de bord Render n'a pas été vérifié et peut différer du Blueprint jusqu'à synchronisation. Le montage `/var/data` a été observé, mais sa persistance après redémarrage n'a pas été vérifiée. Aucune base n'y a été installée.

Le démarrage utilise exclusivement `maintenance.js` : `/` présente la page statique `index.html` avec un statut 503 et sans indexation ; seule `/health` répond normalement. Les API, fichiers de l'application et autres routes restent indisponibles, même si la maintenance Render est désactivée. Le serveur local n'est pas démarré par ce Blueprint ; `RESEAU_DATA_DIR` prévoit `/var/data`, `RESEAU_REQUIRE_MOUNT=true` imposera un montage actif et `RESEAU_REQUIRE_EXISTING_DB=true` exigera une base existante à son ouverture. Le serveur de maintenance n'ouvre pas la base et ne vérifie donc ni le montage ni la base. Il faudra encore vérifier la persistance et les sauvegardes avant toute utilisation réelle.

Le service et le disque entraînent des frais, auxquels peuvent s'ajouter des frais de trafic. Les futurs changements du Blueprint peuvent être synchronisés automatiquement et modifier les coûts : vérifier chaque changement avant publication. Le repère DNS TXT actuel ne rend pas le sous-domaine accessible ; ne pas le modifier ni ajouter de domaine personnalisé avant de disposer d'une destination configurée.

Ce fichier ne rend pas l'application prête à être mise en ligne : il reste à adapter et sécuriser l'accès derrière le proxy, configurer le stockage persistant et les sauvegardes vérifiées, sécuriser les comptes et les vidéos, puis tester le déploiement avant d'ouvrir le service.

## Connexion avec Génération Liaison : objectif non encore disponible

L'objectif est que les personnes déjà connectées à Génération Liaison, quel que soit leur type de compte, puissent accéder au réseau sans ressaisir leurs identifiants. Cela ne signifie pas connecter une personne qui n'a pas de session valide, ni rendre ses publications ou son profil principal publics.

Cette connexion automatique n'est pas encore implémentée. Le site principal utilise ses propres sessions et ne fournit pas actuellement de fournisseur OpenID Connect. Il faut d'abord une autorité d'identité standard réellement configurée et reliée à ces comptes, puis un raccordement sécurisé au réseau ; la version locale conserve ses comptes séparés en attendant.

L'option retenue est de préparer cette autorité sur l'hébergement de Génération Liaison, sans commander ni créer de service à ce stade. Une piste à étudier est la bibliothèque Node.js [oidc-provider](https://github.com/panva/node-oidc-provider) : elle fournit le protocole mais nécessite notamment un stockage persistant, le raccordement aux comptes et une interface d'authentification. Elle n'est ni installée ni configurée ici. Son raccordement aux sessions existantes, ses besoins et ses coûts restent à déterminer avant toute activation.

Un essai isolé en mémoire utilise le service d'authentification existant avec des comptes fictifs des cinq rôles, avec ou sans e-mail. Il vérifie un échange OpenID Connect avec code et PKCE, le refus d'un code rejoué et celui d'une nouvelle connexion avec une session source expirée, révoquée ou désactivée. Il simule aussi une session réseau contrôlée à chaque accès : une session source expirée ou révoquée est refusée, et une panne temporaire de l'autorité bloque l'accès sans effacer la session simulée. Dans cet essai, la révocation d'une session n'interrompt pas les sessions d'autres utilisateurs ni une autre session source encore valide du même utilisateur ; une session réseau déjà refusée après désactivation du compte n'est pas rétablie automatiquement lors de sa réactivation.

Cet essai n'utilise ni comptes réels ni serveurs déployés ; le réseau et ses sessions y sont simulés, et son stockage, ses clés et ses interactions de test ne conviennent pas à la production. Il ne valide pas le raccordement au navigateur et au réseau réels ni leur gestion de la révocation.

Le raccordement devra notamment préserver les restrictions des comptes source, utiliser une identité opaque et une session propre au réseau, empêcher le transfert des mots de passe et des jetons du site, ne pas attribuer automatiquement les droits d'administration du réseau et gérer l'expiration ou la révocation de la session source. Il ne faut pas fusionner automatiquement les comptes existants sur la seule base d'une adresse e-mail. La politique de raccordement, les données partagées et les conditions d'information des personnes devront être définies avant activation. Les principes et limites du projet voisin sont décrits dans `entraide-independante\FEDERATION.md` ; ils ne constituent pas une connexion opérationnelle pour le réseau.
