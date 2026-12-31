# Agenda indépendant : consultation locale

Cette version est limitée à une consultation sur l'ordinateur qui l'exécute. Aucun événement n'est fourni. Le serveur ne se connecte ni au site Génération Liaison ni au service d'entraide, et écoute uniquement sur `127.0.0.1:3210`. Ne pas l'exposer via un proxy ou sur Internet : comptes, dépôt en ligne, modération, sauvegarde et protection d'un service public ne sont pas implémentés. Les pages de démonstration restent distinctes et ne publient aucun événement.

Une version publique distincte, en lecture seule, peut être construite avec `node agenda-independant\construire-public.js` depuis la racine. Elle produit uniquement `docs\index.html`, `docs\consultation.css` et `docs\public.js` pour un hébergement statique, sans fichier de données locales ni serveur d'écriture. Les recherches sont envoyées directement par le navigateur aux sources sélectionnées : celles-ci reçoivent la recherche et l'adresse IP du visiteur. Aucun compte ou inscription n'est proposé. La disponibilité des API et leur autorisation d'accès depuis le navigateur peuvent évoluer. Reconstruire ces fichiers avant toute publication après modification des liens ou des sources.

« Ajouter un événement » ouvre un formulaire repliable qui prépare une proposition dans le logiciel de messagerie du visiteur, adressée à l'équipe. L'utilisateur doit envoyer l'e-mail lui-même ; cela ne publie ni n'enregistre automatiquement l'événement. Un logiciel de messagerie compatible avec les liens `mailto:` est nécessaire.

Au chargement de la page publique, un aperçu national interroge automatiquement DATAtourisme, qui reçoit l'adresse IP du visiteur. Il affiche les annonces en cours ou à venir de la page demandée, sans localisation automatique ni tri par proximité ; les dates sont filtrées page par page et une page peut être vide. Cet aperçu ne couvre que les données disponibles dans cette source, dont la couverture n'est pas exhaustive. Les descriptions fournies sont affichées directement lorsqu'elles sont disponibles ; les références et mentions des producteurs sont conservées.

Sur la page publique, les annonces DATAtourisme sont regroupées par jour lorsque la source indique des jours précis : une annonce peut donc apparaître plusieurs fois. Les plages de plusieurs jours restent dans « Dates multiples ou à vérifier », sans supposer que l'événement a lieu chaque jour. Les filtres de dates ne conservent que les jours et plages correspondants ; les résultats et leur classement restent limités à la page de la source.

Lorsqu'une page de résultats est vide, un message propose des pistes adaptées : modifier les dates actives, consulter les autres pages si elles existent ou essayer une autre recherche. Une page vide ne signifie pas nécessairement qu'il n'y a aucun événement ailleurs.

Les résultats publics présentent une liste compacte : la commune et le titre sont visibles, les détails et l'attribution s'ouvrent au clic ou au clavier. Les dates précises indiquent le jour, le mois et, le cas échéant, « Aujourd'hui », « Demain » ou « Week-end ».

Chaque résultat peut être proposé à l'agenda personnel d'un compte senior, aidant ou professionnel autorisé. Depuis l'application, le lien vers l'agenda public indique uniquement l'adresse du site de retour parmi les deux adresses officielles ; cette adresse est transmise à l'hébergeur de l'agenda, mais aucun identifiant ni jeton de session ne l'est. Le retour privilégie cette même adresse pour retrouver la session web ; une connexion peut néanmoins être nécessaire. La personne choisit une date, une heure et une durée, puis confirme l'ajout dans son agenda. Une durée de 60 minutes est proposée dès la préparation et peut être modifiée de 5 minutes à 24 heures par pas de 5 minutes ; les dates incertaines ne sont pas inventées. L'agenda personnel conserve le titre, la date et la durée, pas l'adresse de l'événement. Depuis l'application mobile native, le navigateur peut demander une nouvelle connexion.

L'heure saisie pour préparer la sortie est celle de Paris : vérifiez-la auprès de l'organisateur, notamment pour une sortie hors de ce fuseau. Elle est convertie dans le fuseau enregistré du compte avant de remplir le formulaire personnel, en conservant le même instant. Une heure inexistante ou ambiguë à Paris, une heure locale ambiguë ou une conversion imprécise empêche l'import automatique et affiche une erreur. La personne vérifie ensuite les champs avant l'enregistrement.

Une fois le rendez-vous enregistré, la rubrique « Consulter l'agenda » s'ouvre sur la date locale choisie pour retrouver la sortie. Un échec d'enregistrement ne déclenche pas cette ouverture.

Sur le site principal, le build web utilise des chemins de ressources absolus sous `/evenements/`, en conservant leur version de cache actuelle. La page fonctionne ainsi avec ou sans barre oblique finale ; aucun numéro de version des ressources ne doit être recopié dans le script de build.

Sur cette copie web, la politique de provenance `strict-origin` transmet au maximum l'origine du site, sans chemin ni paramètres, pour permettre une future intégration du message de consentement Google. Les requêtes vers les sources d'événements conservent explicitement `no-referrer` ; ces sources reçoivent néanmoins la recherche et l'adresse IP du visiteur. La version GitHub Pages et les builds mobiles conservent la politique `no-referrer`. Cela n'active ni les annonces ni le message.

Le pied de page de l'agenda renvoie vers la politique de confidentialité du site principal, quel que soit son hébergement. Avant toute activation publicitaire, cette politique devra être complétée selon les partenaires et les paramètres réellement retenus ; le consentement publicitaire et son retrait devront être vérifiés séparément de la mesure Analytics de l'accueil.

La page publique utilise `https://lmdjpa-create.github.io/generation-liaison/` comme adresse canonique, y compris sur sa copie du site principal, afin d'indiquer une seule adresse préférée aux moteurs de recherche. Le build web reprend les fichiers générés dans `docs` ; reconstruire l'agenda avant le build web. Les pages locales restent exclues de l'indexation. Après publication, le propriétaire peut vérifier une propriété de préfixe d'URL pour cette adresse dans [Google Search Console](https://search.google.com/search-console), soumettre `https://lmdjpa-create.github.io/generation-liaison/sitemap.xml` et demander l'indexation de la page. Google ne garantit ni l'indexation, ni le classement, ni un délai ; les recherches dynamiques par commune ne constituent pas des pages d'événements indexables.

La page publique contient également un mode d'emploi en HTML de la recherche, de la distance et de la pagination, accessible sans attendre le chargement des résultats dynamiques. Il rappelle de vérifier les conditions et l'accessibilité auprès des organisateurs. Il ne décrit pas d'événements individuels et ne prétend pas créer de pages indexables pour chaque commune.

Les liens nationaux comprennent aussi les activités nature de la LPO, les événements en forêt de l'ONF et l'agenda des Monuments nationaux. Ces sources sont consultées sur leurs propres sites ; leurs couvertures sont partielles et les dates, tarifs et réservations doivent y être vérifiés.

La Fête de la science est un rendez-vous annuel, dont le programme dépend de la période. Entreprise et Découverte propose des visites de savoir-faire, et l'agenda indépendant Agenda Animation recense notamment des lectures et ateliers d'écriture. Ces liens ouvrent les sites concernés ; les informations et conditions restent à vérifier auprès des organisateurs.

L'Association française d'astronomie propose des animations, Mon Parcours Handicap recense des événements liés au handicap et l'agenda indépendant Oazis présente une sélection pour seniors. La présence d'un événement dans ces agendas ne garantit ni son accessibilité ni son adéquation à chaque personne : vérifier les conditions auprès de l'organisateur.

SortirPartout et MonPatelin proposent aussi des fêtes de village et autres événements locaux. SortirPartout utilise notamment DATAtourisme ; les annonces peuvent donc se recouper. Aucun agenda ne couvre tous les villages et les informations doivent être vérifiées auprès des organisateurs.

PanneauPocket donne accès aux publications des communes participantes, qui peuvent inclure des événements. Saveur Marché répertorie des marchés par commune et Randopedestre des randonnées par département ; leurs annonces, horaires et conditions doivent être vérifiés. Ces trois sites sont indépendants du service.

Guide Gaulois propose des fêtes de village mais peut afficher des dates passées parmi les événements annoncés ; CourseProche propose des marches, randonnées et autres courses, avec certaines dates estimées ; Agenda Country répertorie notamment des bals. Ces sites indépendants sont accessibles par lien et ne sont pas intégrés à la recherche. Vérifier dates, lieux et conditions directement auprès des organisateurs.

Avec Node.js 24 ou supérieur :

```powershell
cd agenda-independant
node serveur.js
```

Ouvrir `http://127.0.0.1:3210/`. Arrêter le serveur avec Ctrl+C. Au premier démarrage, `data\evenements.json` est créé vide, sans écraser un fichier existant ; ce dossier est ignoré par Git. Une personne utilisant cet ordinateur peut ajouter un événement depuis le formulaire après vérification. Il n'y a pas d'authentification locale : toute personne ayant accès au serveur local peut lire et ajouter des informations. Ne saisir que des informations destinées à être affichées. Aucun événement n'est téléchargé automatiquement.

Les événements locaux peuvent être modifiés ou supprimés depuis la page ; une confirmation est demandée avant suppression. Pour une édition manuelle du fichier, arrêter le serveur et ne pas éditer le fichier pendant qu'il fonctionne. Pour les modifications faites depuis plusieurs onglets, une version de la liste évite d'écraser une modification concurrente : en cas de conflit, actualiser la liste avant de réessayer et reprendre les modifications d'un événement. Ce mécanisme ne protège pas contre un autre programme modifiant le fichier pendant l'enregistrement.

La recherche des événements enregistrés sur cet ordinateur accepte une commune, une catégorie, des dates de début et de fin inclusives et un filtre à partir d'aujourd'hui selon la date locale. Ces critères peuvent se combiner et portent sur toute la liste locale. « Effacer les filtres » les remet tous à zéro sans modifier les événements ni le formulaire d'ajout.

Les résultats sont présentés en lignes, avec la commune en évidence, et regroupés par jour lorsque la source indique une seule journée. Le titre d'un événement issu d'une source ouvre celle-ci dans un nouvel onglet. Les mentions d'attribution et dates de mise à jour figurent sur chaque résultat concerné. Les périodes multiples ou imprécises restent dans un groupe distinct pour éviter de supposer des dates. Pour les sources paginées, ce regroupement et cet ordre concernent uniquement la page affichée.

Après une recherche DATAtourisme ou d'une collectivité, ainsi qu'au changement de page, la page défile vers le message et les résultats. Pour la recherche directe sans commune sélectionnée, ce défilement est évité lorsque des propositions de communes sont attendues ou affichées, afin de laisser le choix accessible. Le défilement respecte la préférence de réduction des animations du navigateur.

Sur l'agenda public, les périodes nationales entièrement passées ou non interprétables sont masquées ; les plages encore en cours restent affichées avec leurs bornes d'origine.

Pour les collectivités, des horaires mal formés ou inversés sont regroupés parmi les dates à vérifier, sans modifier les bornes fournies par la source.

Sur l'agenda public, modifier la commune, le type ou la source d'une recherche efface ses anciens résultats et permet de relancer immédiatement la recherche, sans attendre la réponse précédente. La requête devenue obsolète est annulée et une réponse arrivée malgré tout n'est pas affichée. Les délais des sources restent appliqués. Les filtres de dates de la recherche nationale continuent à s'appliquer immédiatement à la page déjà chargée.

Si les dates sont incomplètes ou inversées, les résultats et leur pagination restent masqués jusqu'à correction, sans perdre la page chargée.

Sur l'agenda public, si la date de fin est passée, un message invite à choisir une date à partir d'aujourd'hui.

Sur l'agenda public, « Effacer les dates » remet à zéro les deux dates sans modifier la commune, le type ou la page chargée et sans relancer de requête. Le masquage des dates passées reste actif.

La recherche de communes permet aussi de modifier le nom ou le département pendant une requête et de la relancer immédiatement : les anciennes propositions ne réapparaissent pas.

Sur l'agenda public, trois emplacements publicitaires se trouvent après la recherche nationale, entre les agendas des collectivités et les autres agendas, puis après la liste des autres agendas. Un emplacement supplémentaire apparaît après chaque groupe de dix résultats visibles dans les recherches DATAtourisme et des collectivités, comptés séparément sur chaque page après filtrage. AdSense est chargé uniquement sur `https://generation-liaison.fr` et uniquement pour cette page d'agenda ; la copie GitHub Pages et l'application privée restent sans publicité. La diffusion dépend du consentement et des paramètres publicitaires applicables.

La recherche DATAtourisme, placée en premier, transmet la commune et le type recherchés à l'API tabulaire publique de data.gouv.fr, sans compte ni clé. Elle parcourt les lignes dont la commune ou le code postal contient le texte recherché dans l'export national des fêtes et manifestations, par pages de 25 et dans la limite de 100 pages. Ainsi, rechercher « Paris » peut aussi renvoyer « Le Touquet-Paris-Plage » : vérifier la commune affichée. Le filtre brocantes correspond aux catégories `GarageSale` et `BricABrac` de DATAtourisme ; le classement de la source peut être incomplet. Sur la page publique, le masquage des dates passées et la période personnalisée s'appliquent uniquement à la page affichée : une page peut être vide même si d'autres contiennent des événements à venir. La date du jour est celle de l'ordinateur, et les résultats dont les périodes sont non interprétables et sans correspondance connue sont masqués et comptés. Une période qui chevauche les dates recherchées ne prouve pas une manifestation chaque jour : les dates et les lieux doivent être revérifiés. Les informations affichées portent le nom du producteur et la date de mise à jour ; la version locale propose aussi un lien vers l'identifiant DATAtourisme. La version publique n'affiche pas de lien direct pour ces résultats. Les résultats incomplets, notamment ceux sans identifiant de source valide, sont ignorés et comptés. Les données sont réutilisées sous [Licence Ouverte 2.0](https://www.datatourisme.fr/utiliser-les-donnees/) ; aucune donnée de brocantes.org ou vide-greniers.org n'est copiée. L'API peut changer ou être indisponible.

Dans la recherche DATAtourisme publique et la recherche DATAtourisme locale, les raccourcis « Aujourd'hui » et « Ce week-end » remplissent les dates de la période en fonction de l'heure locale de l'ordinateur. Le week-end est le samedi et le dimanche de la semaine courante ; sur la page publique, le samedi passé reste masqué si l'on est dimanche. « Effacer les dates » vide les dates.

Dans le panneau « Trouver des événements par commune », saisir un nom ou un code postal, puis utiliser le bouton de recherche placé juste après les premiers champs. Le département, le type, la distance et les dates sont facultatifs. Après modification du département, du type ou de la distance, relancer la recherche ; les dates filtrent immédiatement la page affichée. Le même bouton consulte le [répertoire officiel des communes](https://geo.api.gouv.fr/decoupage-administratif/communes) et permet de rechercher les événements. Sans département ni rayon, une recherche directe des événements est également lancée : des communes de nom proche peuvent apparaître. Choisir une proposition et son code postal lance automatiquement la recherche précise, sans enregistrer d'événement. Pour un rayon ou un département, une commune précise doit être identifiée afin d'éviter de confondre des communes homonymes. Si le répertoire est indisponible, la recherche directe reste possible sans département ni rayon. Les dates ne filtrent que la page affichée.

Après sélection d'une commune dont le département est reconnu, le bouton « Voir les liens du département de cette commune » ouvre les agendas correspondants. Si un autre filtre est déjà saisi, son remplacement demande confirmation et il peut être rétabli. Ces liens ne couvrent pas nécessairement le village sélectionné.

Avec un département ou un rayon, une unique proposition correspondant exactement au nom saisi et à un seul code postal, ou à un code postal saisi, est sélectionnée automatiquement. Pour un rayon, elle doit disposer de coordonnées. Les noms partiels, les homonymes, les codes postaux ambigus et les résultats incomplets restent à choisir manuellement.

Si aucune commune utilisable n'est trouvée, si ses coordonnées manquent ou si le répertoire est indisponible, un message près des résultats indique comment poursuivre.

La liste des départements provient du [répertoire officiel des départements](https://geo.api.gouv.fr/decoupage-administratif/departements), consulté le 5 décembre 2026 ; elle n'est pas actualisée automatiquement. Le filtre concerne les communes proposées, pas l'ensemble des événements d'un département. Le répertoire propose au maximum 10 communes : préciser la recherche si nécessaire. Sans rayon, après sélection, la source est interrogée par code postal et chaque page est filtrée localement sur le nom exact et le code choisi. Le total indiqué concerne toutes les correspondances du code postal, pas seulement la commune choisie : consulter les autres pages, même si la page affichée est vide. Un résultat absent ne prouve pas qu'aucun événement n'existe dans le village ; la couverture et l'actualisation dépendent des producteurs.

Après avoir choisi une commune disposant de coordonnées dans le répertoire, on peut sélectionner un rayon de 5, 10, 20, 30 ou 50 km, ou conserver la recherche dans la commune seule. Pour le rayon, les coordonnées du centre sont transmises à DATAtourisme : une zone approximative est recherchée, puis chaque page est filtrée selon la distance à vol d'oiseau jusqu'aux coordonnées des événements. Les événements retenus indiquent leur distance approximative depuis le centre choisi et, au sein de chaque journée, sont classés du plus proche au plus éloigné. Les données sans coordonnées valides sont masquées ; la source peut être incomplète ou imprécise. Le total concerne la zone approximative, pas le rayon exact : consulter les autres pages, y compris si une page est vide. La limite de 100 pages reste applicable. Ce rayon concerne la recherche DATAtourisme, pas les agendas des collectivités ni les liens externes.

Après sélection, si le département est reconnu dans la liste locale, « Voir les liens du département de cette commune » applique son numéro au filtre des autres agendas et y place le curseur. Le code officiel de département est utilisé lorsqu'il est disponible ; sinon, son nom est recherché dans la liste locale. S'il n'est pas reconnu, un message invite à chercher les liens par nom de territoire. Une confirmation est demandée avant de remplacer un filtre différent déjà renseigné ; « Rétablir le filtre précédent » permet de revenir à celui-ci, tant que le filtre n'a pas été modifié manuellement. Ce choix ne lance pas de recherche DATAtourisme et n'ouvre pas de site externe. Modifier ensuite la commune saisie annule la sélection et masque ce raccourci.

Un résultat ne s'enregistre jamais automatiquement : « Préparer un ajout local » remplit le formulaire après confirmation si une saisie est déjà en cours. Choisir explicitement une date comprise dans une période interprétable, vérifier les informations et compléter notamment le lieu s'il manque, puis enregistrer. La copie représente une seule journée, même si la source indique plusieurs jours ou périodes ; une date déjà enregistrée pour la même source ne peut être ajoutée une deuxième fois. Un résultat sans période interprétable ne peut pas être préparé. La copie conserve dans le fichier son producteur, sa date de mise à jour, son lien, ses périodes d'origine et la licence ; ces mentions restent affichées après modification. Elle ne se met pas automatiquement à jour lorsque la source change. Les anciens événements sans provenance restent utilisables.

La section « Agendas des collectivités » interroge, au choix et sans clé, les API publiques de [Nantes Métropole](https://data.nantesmetropole.fr/explore/dataset/244400404_agenda-evenements-nantes-metropole_v3/), de la [Ville de Paris](https://opendata.paris.fr/explore/dataset/que-faire-a-paris-/), de [Bordeaux Métropole](https://datahub.bordeaux-metropole.fr/explore/dataset/met_agenda/), de la [Région Occitanie](https://data.laregion.fr/explore/dataset/agendas-participatif-des-sorties-en-occitanie/) et du [Frontonnais](https://data.haute-garonne.fr/explore/dataset/agenda-du-frontonnais/), qui comprend dix communes. La recherche transmet la commune à la seule source sélectionnée, par pages de 25 et dans la limite de 100 pages. Sur la page publique, la source filtre les événements dont la date de fin est aujourd'hui ou ultérieure selon la date locale ; les résultats passés ou dont la date de fin est illisible sont aussi masqués à l'affichage. Le filtre brocantes s'appuie sur le titre et les mots-clés de la collectivité et n'est pas exhaustif. Les résultats peuvent dupliquer DATAtourisme ; vérifier l'événement auprès de la source. Les premières et dernières dates sont des bornes et ne prouvent pas que l'événement a lieu tous les jours entre les deux. En Occitanie, la date de mise à jour affichée est celle du jeu de données, pas de l'événement. Les résultats et leur attribution sont affichés mais ne sont pas enregistrés localement. Nantes, l'Occitanie et le Frontonnais utilisent la Licence Ouverte 2.0, Bordeaux la Licence Ouverte et Paris la licence ODbL : leur réutilisation exige de respecter les conditions propres à chaque jeu. Les images et coordonnées des contributeurs ne sont pas demandées.

La [Région des Pays de la Loire](https://data.paysdelaloire.fr/explore/dataset/agenda-culture-de-la-region-des-pays-de-la-loire/) propose également un agenda, sous Licence Ouverte 2.0, limité aux manifestations soutenues par la Région. L'agenda d'origine, la date de mise à jour de l'événement et le lien fourni par la source sont affichés ; un lien hors OpenAgenda est remplacé par le lien vers le jeu de données. Les résultats sont consultés sans enregistrement et ne représentent pas tous les événements de la région.

L'[agenda Cultures en Haute-Garonne](https://data.haute-garonne.fr/explore/dataset/evenements-publics/) réunit une sélection d'événements culturels du département sous Licence Ouverte 2.0, sans prétendre couvrir toutes les manifestations. L'agenda d'origine, la date de mise à jour et un lien OpenAgenda sont affichés ; un lien non sûr est remplacé par le lien vers le jeu de données. Les résultats restent en consultation seule.

L'[agenda du Bassin Auterivain](https://data.haute-garonne.fr/explore/dataset/agenda-du-bassin-auterivain/) rassemble des événements de la communauté de communes, sous Licence Ouverte 2.0. Il peut recouper les autres agendas ; ses résultats restent en consultation seule avec leur agenda d'origine, leur date de mise à jour et leur lien OpenAgenda, ou à défaut le lien vers le jeu de données.

L'[agenda d'Orléans Métropole](https://data.orleans-metropole.fr/explore/dataset/agenda-orleans-metropole/) couvre des événements des communes de la métropole, sous Licence Ouverte 2.0. Les résultats restent en consultation seule avec leur agenda d'origine, leur date de mise à jour et leur lien OpenAgenda, ou à défaut le lien vers le jeu de données. Leur présence et leur actualité dépendent des contributeurs.

L'[agenda de Clermont-Ferrand](https://opendata.clermontmetropole.eu/explore/dataset/agenda-vcf/) rassemble une sélection d'événements sur le territoire clermontois, sous Licence Ouverte 2.0. Les résultats indiquent le propriétaire de la donnée, la date de modification et un lien vers le jeu de données ; ils restent en consultation seule. Les dates indiquées sont des bornes : vérifiez les jours et horaires auprès de la source, notamment pour les événements récurrents. La couverture et la mise à jour ne sont pas garanties.

La section « Consulter d'autres agendas » propose des liens vers des sites tiers nationaux, locaux et régionaux, notamment pour les quatre départements de Franche-Comté, les Pays de la Loire, Lille, Lyon, Marseille, Rennes, Strasbourg, la Corse et l'outre-mer. Les agendas du Berry et du Val de Loire ne couvrent pas nécessairement tout le Centre-Val de Loire ; Découverte Nouvelle-Aquitaine, Agenda Corsica et KLF sont des sites indépendants. L'agenda indépendant [Allez, on sort !](https://allezonsort.fr/) réutilise notamment DATAtourisme : ses résultats ne sont donc pas nécessairement différents. Le [catalogue e-SPRIT des Pays de la Loire](https://data.paysdelaloire.fr/explore/dataset/234400034_070-002_offre-touristique-fetes_et_manifestations-rpdl/) comprend fêtes et brocantes ; ses données sont sous ODbL et restent consultées directement sur le portail régional, sans extraction par notre application. Ce sont des accès directs, pas des sources intégrées à la recherche : aucun contenu n'est copié, aucune requête n'est envoyée à ces sites avant ouverture volontaire et leurs propres conditions s'appliquent. Leur couverture, leur actualité et leur disponibilité ne sont pas garanties ; notamment les liens d'Ajaccio, du nord de la Martinique et du nord de La Réunion ne couvrent pas nécessairement leur région entière. L'export national DATAtourisme ne garantit pas non plus des résultats pour chaque commune ou territoire.

Des liens directs vers les agendas de Bordeaux, Montpellier, Nantes et Toulouse couvrent leurs villes et alentours ; ils peuvent recouper les recherches déjà proposées pour certaines collectivités.

Clermont-Ferrand, Grenoble, Le Havre et Rouen disposent aussi de liens directs. L'agenda grenoblois ne recense que les événements organisés ou soutenus par la Métropole ; celui de Clermont-Ferrand peut recouper les résultats de la recherche clermontoise.

Des liens directs complètent aussi les agendas de Brest Métropole, de Saint-Étienne et de Toulon ; leur couverture reste locale.

Angers, Caen, Orléans et Perpignan disposent également de liens vers leurs agendas municipaux ou touristiques. L'agenda d'Orléans peut recouper les résultats de la recherche des collectivités.

Des agendas municipaux ou touristiques locaux sont aussi proposés pour Amiens, Besançon, Limoges et Poitiers.

Les agendas touristiques de Reims et du lac d'Annecy couvrent également leurs alentours ; celui de Destination Nancy présente les manifestations de la métropole et de ses équipements.

Les agendas touristiques de La Rochelle, du Mans et de Tours proposent aussi des sorties dans leurs environs ; certaines annonces peuvent nécessiter une vérification des dates.

Les agendas de Chartres et Vannes viennent des municipalités ; ceux de Pau et Bayonne viennent des offices de tourisme et peuvent aussi présenter des sorties autour des villes.

Les agendas d'Avignon, Chambéry, Nîmes et Valence-Romans complètent les liens existants ; les événements de la Drôme et du Vaucluse peuvent se retrouver dans plusieurs agendas.

Les agendas touristiques d'Albi, Auxerre, Bourges et Lorient incluent également des sorties dans leurs environs ; leurs événements peuvent recouper d'autres sources régionales.

Les agendas d'Agen et de Montauban proposent des sorties locales ; ceux de Laval et de Troyes couvrent aussi leurs agglomérations et peuvent recouper d'autres sources.

Les offices de tourisme proposent aussi des liens pour Aurillac, Brive et Rodez et leurs alentours. La page de Rodez renvoie à des rubriques de sorties plutôt qu'à une liste unique ; ces agendas peuvent recouper d'autres sources.

Les agendas touristiques de Digne-les-Bains et Gap couvrent leurs alentours ; Sortir Épinal est recommandé par la Ville, et l'agenda de Nevers ajouté ici concerne les événements culturels.

Les agendas d'Alençon, Blois, Périgueux et Saint-Brieuc complètent les liens locaux ; celui de la baie de Saint-Brieuc couvre également les communes voisines.

Les liens de Foix, Guéret et La Roche-sur-Yon donnent accès à des agendas touristiques locaux couvrant aussi leurs environs.

Les agendas touristiques d'Auch, Charleville-Mézières et Sedan, Niort et Vesoul couvrent également des communes voisines et peuvent recouper d'autres sources.

Pour le Gers, des liens vers l'agenda du Département et les agendas touristiques de l'Astarac, des Bastides de Lomagne, d'Armagnac d'Artagnan, de Cazaubon, des Coteaux Arrats Gimone, de la Gascogne Toulousaine, du Savès et de Cœur Sud-Ouest facilitent la recherche dans les villages. Cœur Sud-Ouest inclut aussi des communes des Hautes-Pyrénées et des Pyrénées-Atlantiques. Ces liens s'ouvrent sur les sites des producteurs et ne sont pas intégrés à la recherche DATAtourisme ; les événements peuvent se recouper et la couverture varie.

Les agendas touristiques de Châteauroux, Colmar et Moulins et l'agenda municipal de Tarbes complètent les liens existants ; certains concernent également des communes voisines.

L'agenda de la Ville de Mont-de-Marsan et celui de l'office de tourisme de Tulle présentent aussi des événements dans leurs alentours ; leurs annonces peuvent recouper d'autres sources.

L'agenda municipal de Laon et l'agenda touristique de Chalon-sur-Saône complètent cette sélection ; ce dernier couvre également des communes du Grand Chalon.

Les agendas municipaux de Bar-le-Duc et Privas ainsi que l'agenda touristique de Mende complètent la sélection ; celui de Mende peut recouper l'agenda départemental.

Les agendas municipaux de Sarlat et Saint-Dié-des-Vosges et l'agenda touristique de Verdun offrent des sources locales supplémentaires ; leurs événements peuvent figurer dans d'autres agendas.

Les agendas touristiques de Figeac, Millau et Saint-Malo couvrent également leurs alentours. Celui du Grand-Figeac comprend des communes du Lot et de l'Aveyron ; les annonces peuvent recouper d'autres sources.

Les agendas touristiques d'Alès et des Cévennes, d'Arles et de Camargue et celui de Dax par Tourisme Landes complètent les sources locales existantes.

Les agendas touristiques de la baie de Morlaix et du pays de Vitré couvrent aussi les communes alentour et peuvent recouper d'autres sources.

Les agendas touristiques du Puy-en-Velay et de Saint-Flour couvrent leurs alentours ; l'agenda municipal de Vichy complète ceux de l'Allier.

Les agendas touristiques de Cholet et de Saumur couvrent également leurs alentours ; celui de Saumur propose aussi des événements hors Maine-et-Loire.

Les agendas touristiques de Fontenay-le-Comte et Rochefort présentent aussi des sorties dans leurs territoires respectifs et peuvent recouper d'autres sources.

Les agendas touristiques de Cherbourg et Coutances complètent celui de Granville Terre et Mer, dont le lien proposé affiche les manifestations du jour.

Les agendas touristiques de Bayeux, Dieppe et Lisieux couvrent aussi leurs environs ; certaines annonces peuvent recouper d'autres sources.

L'agenda touristique d'Arras et du pays d'Artois et l'agenda municipal de Saint-Quentin complètent les sources locales existantes.

L'agenda touristique de Dunkerque et l'agenda municipal de Lens complètent les liens des Hauts-de-France ; les événements peuvent recouper d'autres sources.

L'agenda de la communauté de communes d'Avallon et celui de l'office de tourisme de Sens présentent également des sorties dans leurs environs.

Les agendas touristiques de Dole et de Pontarlier couvrent également des communes voisines ; les annonces peuvent recouper les sources départementales.

Les agendas touristiques d'Aix-les-Bains et de Thonon-les-Bains couvrent aussi leurs environs ; l'agenda municipal d'Albertville complète les liens savoyards.

Les agendas du Roannais et de Vienne Condrieu présentent aussi des sorties alentour ; celui de Vienne Condrieu couvre des communes de l'Isère, du Rhône et de la Loire.

Les agendas touristiques de Bourg-en-Bresse et de Montélimar incluent également des sorties dans leurs environs.

Les agendas touristiques de Béziers et de Carcassonne présentent également des sorties dans leurs alentours.

L'agenda touristique du Cap d'Agde inclut des communes voisines ; celui d'Hérault Tourisme est ciblé sur Sète.

L'agenda de Castres est municipal ; ceux du Comminges et de Gers Armagnac incluent plusieurs communes de leurs territoires respectifs.

L'agenda de Bergerac est municipal ; celui du bassin d'Arcachon couvre également des communes voisines.

Les agendas touristiques de Cognac et de Saintes incluent aussi des sorties dans leurs environs.

L'agenda touristique du pays d'Angoulême couvre ses communes voisines ; ceux de Royan et de Saint-Jean-d'Angély sont principalement locaux.

L'agenda du bocage bressuirais couvre Bressuire et les communes alentour.

Les agendas de Challans et du pays de Saint-Gilles-Croix-de-Vie couvrent également des communes voisines.

Les agendas de La Baule-Guérande, de Saint-Nazaire et de Pornic couvrent leurs alentours ; celui de La Baule-Guérande présente aussi des événements dans le Morbihan.

Les agendas de Dinan, de Guingamp-Paimpol et de la Côte de Granit Rose incluent plusieurs communes de leurs territoires respectifs.

L'agenda de Concarneau à Pont-Aven couvre neuf communes du Finistère sud.

Les agendas d'Auray-Quiberon et de Pontivy présentent également des sorties dans leurs communes voisines.

L'agenda de Fougères inclut les environs ; celui du pays de Redon couvre notamment des communes d'Ille-et-Vilaine, de Loire-Atlantique et du Morbihan.

L'agenda de Quimperlé présente les sorties de la ville ; celui du Pays bigouden couvre plusieurs communes autour de Pont-l'Abbé.

Les agendas de Crozon-Aulne maritime et de Landerneau-Daoulas couvrent également plusieurs communes de leurs territoires.

L'agenda de Lamballe Terre & Mer présente des rendez-vous de l'agglomération ; celui de Loudéac est proposé par Côtes d'Armor Destination.

L'agenda de Flers Agglo couvre plusieurs communes ; celui d'Argentan est proposé par Normandie Tourisme.

Les agendas de Deauville et de Honfleur incluent les environs ; celui de Honfleur présente aussi des événements dans l'Eure.

Les agendas de Bernay et de Vernon-Giverny proposent également des sorties dans les communes alentour.

Les agendas de Fécamp et de la Côte d'Albâtre incluent plusieurs communes de Seine-Maritime.

Les agendas de Compiègne et de Chantilly-Senlis comprennent aussi des sorties dans les communes alentour.

L'agenda de Beauvais présente les événements de la ville ; celui de Creil Sud Oise couvre plusieurs communes du territoire.

L'agenda de Château-Thierry présente les événements de la ville ; celui du Grand Soissons inclut les communes de l'agglomération.

Les agendas d'Abbeville et de Péronne présentent aussi des sorties en baie de Somme et en Haute Somme.

Les agendas du Douaisis et du Valenciennois couvrent également des communes autour de Douai et de Valenciennes.

Les agendas de Calais et de Béthune-Bruay comprennent également des rendez-vous dans les communes voisines.

Les agendas de Châlons-en-Champagne et d'Épernay couvrent également leurs environs ; certaines annonces peuvent se recouper.

Les agendas de Langres et de Saint-Dizier proposent des rendez-vous locaux en Haute-Marne.

L'agenda de Gérardmer Hautes Vosges présente également des sorties dans les communes alentour.

Les agendas de Haguenau, Sélestat et Mulhouse comprennent des événements dans les communes alentour.

L'agenda de la région de Molsheim-Mutzig et celui de la Ville de Wissembourg complètent les liens du Bas-Rhin.

Les agendas de Guebwiller, Ribeauvillé-Riquewihr et Thann-Cernay proposent des sorties dans le Haut-Rhin et leurs alentours.

L'agenda de la Ville d'Altkirch et celui de la vallée de Munster complètent les liens du Haut-Rhin ; ce dernier propose notamment un programme sur sept jours à télécharger.

Les agendas touristiques de Forbach, Sarrebourg et Sarreguemines comprennent aussi des sorties dans leurs environs en Moselle.

Ceux du pays de Bitche, de Saint-Avold et de Thionville proposent également des manifestations dans les communes alentour.

Les agendas municipaux de Lunéville et de Toul complètent les liens de Meurthe-et-Moselle.

Les agendas du Val d'Ardenne et du Sud-Ardennes couvrent notamment Givet, Revin, Rethel, Vouziers et les villages alentour.

L'agenda de Chaource et celui du Nogentais et des vallées de la Seine et de l'Aube complètent les liens de l'Aube.

Les agendas de Chablis-Tonnerrois, du Jovinien et de Serein-Armance proposent des événements dans l'Yonne et les communes alentour.

Les agendas touristiques de Beaune et de Montbard proposent des sorties en Côte-d'Or et aux alentours.

Les agendas d'Autun et de Mâcon incluent leurs environs ; l'office de tourisme de Paray-le-Monial propose un programme trimestriel.

Les agendas de Cluny, du Creusot-Montceau et de Tournus couvrent aussi leurs communes alentour ; leurs annonces peuvent se recouper.

L'agenda touristique de Clamecy couvre le Haut Nivernais ; celui de Cosne-Cours-sur-Loire est proposé par le site indépendant JDS et inclut des communes alentour. L'agenda de Decize est municipal.

JDS propose aussi un agenda pour Château-Chinon. L'agenda touristique du Cœur du Jura couvre notamment Arbois, Poligny et Salins-les-Bains ; il peut inclure des événements des territoires voisins.

L'agenda touristique de Champagnole et Nozeroy couvre les communes alentour ; les agendas de Lons-le-Saunier et de Saint-Claude sont proposés par le site indépendant JDS.

Les agendas de Baume-les-Dames et de Montbéliard sont municipaux ; celui de Morteau et des alentours est proposé par JDS.

L'agenda de Lure est municipal ; ceux de Gray et de Luxeuil-les-Bains sont proposés par JDS et incluent leurs alentours.

L'agenda Ça Bouge aux 1000 Étangs couvre notamment Faucogney et Mélisey ; l'agenda indépendant JDS propose des sorties à Belfort et aux alentours.

Les agendas d'Ambérieu-en-Bugey et de Belley sont municipaux ; celui du Haut-Bugey couvre notamment Oyonnax, Nantua et leurs environs.

Les agendas de la Dombes, de Dombes Saône Vallée et du Pays de Gex couvrent les communes alentour ; leurs annonces peuvent se recouper.

Les agendas d'Aubenas-Vals, du Cœur d'Ardèche et des Gorges de l'Ardèche couvrent leurs communes alentour ; celui des Gorges propose aussi des activités.

L'agenda d'Annonay est proposé par JDS. Les agendas touristiques de Lamastre et des Cévennes d'Ardèche incluent leurs environs ; celui de Tournon et Tain couvre les deux rives du Rhône.

Les agendas touristiques du Diois et de la Vallée de la Drôme couvrent notamment Die, Crest et leurs alentours ; celui de Nyons est municipal.

L'agenda touristique de Grignan et Valréas couvre leurs environs dans la Drôme et le Vaucluse ; ceux de Saint-Paul-Trois-Châteaux et de Saint-Vallier sont municipaux.

L'agenda de Saint-Donat-sur-l'Herbasse est municipal ; la page de sorties de La Chapelle-en-Vercors présente aussi des activités dans le Royans et d'autres communes du Vercors.

Dans le Vaucluse, les agendas d'Apt, Bollène, Carpentras, Cavaillon, L'Isle-sur-la-Sorgue, Le Thor, Monteux, Morières-lès-Avignon, Mormoiron, Pernes-les-Fontaines, Pertuis, Sorgues et Vaison-la-Romaine sont municipaux ; celui d'Orange est proposé par l'office de tourisme. Les agendas municipaux de Malaucène et de Mazan incluent aussi des événements des alentours.

L'agenda de Saint-Didier est communal. Les liens vers Gordes et Sault sont des sélections locales de l'agenda touristique du Vaucluse et peuvent recouper l'agenda départemental.

Dans les Alpes-de-Haute-Provence, l'agenda de Sisteron est municipal ; ceux de Castellane, du pays de Forcalquier et du pays de Manosque sont touristiques. Ce dernier inclut notamment Vinon-sur-Verdon dans le Var.

L'agenda de Seyne est communal ; ceux de Barcelonnette et de la vallée de l'Ubaye ainsi que du Val d'Allos sont touristiques.

Dans les Hautes-Alpes, les agendas de Briançon et d'Embrun sont municipaux ; celui du Guillestrois et du Queyras couvre plusieurs villages.

L'agenda de Saint-Bonnet-en-Champsaur est communal. Ceux de Veynes et des Sources du Buëch et de Laragne-Montéglin sont touristiques ; ce dernier inclut aussi des événements à Lachau dans la Drôme.

Les agendas touristiques du Champsaur-Valgaudemar et de Serre-Ponçon couvrent plusieurs communes ; la sélection du pays des Écrins présente des temps forts et n'est pas nécessairement exhaustive.

Dans le Var, les agendas de Draguignan, Fréjus et Hyères sont municipaux ; celui de Brignoles est proposé par l'office de tourisme.

Les agendas de La Seyne-sur-Mer, Saint-Maximin-la-Sainte-Baume et Six-Fours-les-Plages sont municipaux ; celui de Saint-Raphaël est touristique.

Les agendas du Beausset, du Luc-en-Provence et du Muy sont municipaux.

Les agendas de Cuers et de Vidauban sont également municipaux.

Ceux de La Garde et d'Ollioules sont municipaux ; ceux de La Valette-du-Var et de Saint-Cyr-sur-Mer sont touristiques.

L'agenda du Pradet est municipal ; ceux de Bandol, Carqueiranne et La Crau sont touristiques.

Les agendas de Cogolin et de La Londe-les-Maures sont municipaux ; ceux de Saint-Tropez et de Sainte-Maxime sont touristiques.

Les agendas de Bormes-les-Mimosas, Cavalaire-sur-Mer, Le Lavandou et Saint-Mandrier-sur-Mer sont touristiques.

L'agenda du Castellet est municipal ; ceux de Grimaud et du pays de Fayence sont touristiques, ce dernier couvrant plusieurs villages. La sélection touristique de Roquebrune-sur-Argens peut contenir des événements passés : vérifier les dates.

Les agendas de La Farlède, Pierrefeu-du-Var, Puget-sur-Argens et Solliès-Pont sont municipaux.

L'agenda d'Aups est communal ; ceux de Barjols, Cotignac et Rians sont proposés par Provence Verte & Verdon Tourisme.

L'agenda de Tourves et les annonces de Saint-Zacharie sont communaux ; les agendas de Garéoult et de Nans-les-Pins sont touristiques. Les annonces de Saint-Zacharie peuvent conserver des événements passés : vérifier les dates.

Les agendas de Ramatuelle et de La Croix-Valmer sont touristiques. Celui de Gassin comprend aussi des animations d'autres communes du golfe de Saint-Tropez ; l'agenda touristique du golfe couvre notamment Rayol-Canadel-sur-Mer et peut recouper les autres sources.

Les agendas de Forcalqueiret, Néoules, Rocbaron et Sainte-Anastasie-sur-Issole sont proposés par Provence Verte & Verdon Tourisme ; celui de Sainte-Anastasie inclut aussi des rendez-vous à Brignoles.

Ceux de Camps-la-Source, Carcès, Entrecasteaux et du Val sont également proposés par Provence Verte & Verdon Tourisme ; celui de Camps-la-Source comprend aussi des rendez-vous à Brignoles.

Les agendas de Bras, Correns, La Celle et Pontevès sont également proposés par Provence Verte & Verdon Tourisme ; leur contenu peut varier selon la période.

Ceux de Fox-Amphoux, Pourrières, Tavernes et Varages proviennent aussi de Provence Verte & Verdon Tourisme ; leur contenu peut varier selon la période.

Les agendas de Cabasse, Flassans-sur-Issole et du Thoronet sont communaux ; celui de Cabasse peut inclure des événements des alentours. L'agenda de Pourcieux est touristique.

Les agendas de Carnoules, Gonfaron, Pignans et Puget-Ville sont communaux.

Ceux de Collobrières, La Roquebrussanne et des Arcs-sur-Argens sont communaux ; des annonces passées peuvent rester sur la page de La Roquebrussanne. L'agenda touristique de Méounes-lès-Montrieux inclut aussi des rendez-vous à Brignoles.

Les agendas de Callas et Trans-en-Provence sont communaux, comme le programme annuel des festivités de Salernes. Vérifier les dates, certaines annonces pouvant rester affichées après l'événement ; à Trans-en-Provence, choisir le mois dans l'agenda.

Fayence et Seillans disposent aussi d'agendas communaux, qui peuvent recouper l'agenda touristique du pays de Fayence.

L'agenda de Villecroze est communal ; celui de Lacs et Gorges du Verdon est touristique et couvre 16 villages, dont Aiguines, Bauduen, Tourtour et Villecroze. Les deux sources peuvent se recouper.

L'agenda de Régusse est communal ; l'agenda touristique Lacs et Gorges du Verdon couvre aussi Régusse et Les Salles-sur-Verdon.

Les agendas de Cassis et La Ciotat sont communaux ; ceux d'Allauch et du pays d'Aubagne sont touristiques. Ce dernier couvre notamment Aubagne, Auriol et Saint-Zacharie, dans le Var.

L'agenda de Salon-de-Provence est communal ; ceux d'Istres, Marignane et Martigues sont proposés par leurs offices de tourisme. Certaines sources peuvent se recouper.

Les agendas de Fos-sur-Mer, Saint-Martin-de-Crau et Saint-Rémy-de-Provence sont communaux ; ceux de Gardanne et de Cœur de Provence sont touristiques. Ce dernier couvre notamment Tarascon, Saint-Martin-de-Crau, Boulbon et Saint-Pierre-de-Mézoargues, et peut recouper l'agenda communal.

Berre-l'Étang et La Fare-les-Oliviers proposent des agendas communaux ; Châteaurenard publie notamment son agenda mensuel en PDF. L'agenda touristique Destination Camargue couvre les Saintes-Maries-de-la-Mer et peut recouper celui d'Arles et Camargue.

Les agendas de Mallemort, Orgon, Plan-de-Cuques et Rognac sont communaux ; celui de Port-Saint-Louis-du-Rhône est proposé par l'office de tourisme.

Les agendas d'Auriol, Lambesc, Saint-Chamas, Trets et Velaux sont communaux. Celui d'Auriol peut recouper l'agenda touristique du pays d'Aubagne ; certaines annonces de Saint-Chamas restent affichées après leur date.

Fuveau, Grans, Peypin, Roquevaire et Simiane-Collongue proposent des agendas communaux. Celui de Peypin conserve aussi un historique ; Roquevaire et Peypin peuvent recouper l'agenda touristique du pays d'Aubagne.

Les liens de Bouc-Bel-Air, Le Rove, Meyreuil, Rousset (Bouches-du-Rhône) et Ventabren renvoient à des agendas ou annonces communales. Certains peuvent conserver des événements passés.

Carry-le-Rouet dispose d'un agenda touristique ; Cuges-les-Pins, Ensuès-la-Redonne, Lançon-Provence et Sausset-les-Pins proposent des agendas communaux. Celui de Cuges-les-Pins peut recouper l'agenda touristique du pays d'Aubagne.

Cabriès-Calas, Éguilles, Les Pennes-Mirabeau, Mouriès et Rognonas proposent des agendas communaux. Certains peuvent conserver des annonces passées.

Barbentane, La Roque-d'Anthéron, Peyrolles-en-Provence, Saint-Cannat et Sénas proposent des agendas communaux ; celui de Barbentane conserve également des événements passés.

Graveson, Noves et Les Paluds, Saint-Andiol et Saint-Étienne-du-Grès proposent des agendas communaux ; leurs annonces peuvent recouper les sources touristiques locales.

Jouques dispose d'un agenda touristique et Venelles d'un agenda communal. Pour Mimet et Saint-Mitre-les-Remparts, les liens mènent aux actualités et annonces de l'office de tourisme et de la mairie : des événements passés peuvent y rester visibles.

Aurons présente des actualités et annonces communales ; La Destrousse, Meyrargues et Le Puy-Sainte-Réparade proposent des agendas municipaux. Leurs annonces peuvent recouper les sources touristiques locales ou inclure des événements passés.

Les sites indépendants Samedis et OuChiner réutilisent notamment DATAtourisme : leurs résultats peuvent donc recouper notre recherche nationale. L'agenda des musées départementaux de l'Isère est proposé en lien direct : son jeu ouvert décrit les horaires en texte libre et n'est pas intégré comme recherche de dates ici.

Des agendas départementaux sont également accessibles directement pour l'Allier, le Cantal, la Haute-Loire, le Calvados, la Manche, l'Orne, la Creuse, les Deux-Sèvres, la Dordogne, la Haute-Vienne, les Landes, l'Ariège, l'Aude, l'Aveyron, le Gard, le Gers, les Hautes-Pyrénées, le Lot, la Lozère, les Pyrénées-Orientales, le Tarn, le Tarn-et-Garonne, les Ardennes, la Haute-Marne, la Meuse, la Moselle, l'Aisne, le Pas-de-Calais, la Somme et la Vendée, ainsi qu'un agenda indépendant pour Mayotte. L'agenda du Sud Charente est limité à une partie du département. Ces liens peuvent se recouper avec d'autres sources et ne garantissent pas la présence d'événements dans chaque commune.

Des liens complémentaires couvrent les Terres de Corrèze, les Terres d'Aveyron et les événements annoncés par la commune de Bachy dans le Nord ; les deux premiers ne représentent qu'une partie de leur département.

En outre-mer, Guadeloupe.net est un site indépendant : son agenda culturel propose une sélection de sorties. À Saint-Barthélemy, l'office de tourisme présente une sélection d'événements dont les dates sont à vérifier. Guide Saint-Martin est un site indépendant couvrant les côtés français et néerlandais de l'île. En Polynésie française, l'agenda indépendant TOʻERE reprend les événements de Tahiti Agenda sur une fenêtre annoncée de 120 jours ; sa couverture peut être limitée selon les îles. En Nouvelle-Calédonie, les agendas touristiques des provinces Sud et Nord couvrent chacun leur territoire ; celui du Nord peut conserver des événements passés.

En Guyane, la ville de Kourou publie des événements et des actualités ; à Mayotte, la commune de Chiconi propose un agenda culturel et sportif. Ces pages municipales peuvent aussi conserver des annonces passées : vérifier les dates sur leur site.

En Bretagne, des liens départementaux dirigent vers Découverte Bretagne, site indépendant, pour les Côtes-d'Armor, le Finistère et le Morbihan, et vers l'agenda touristique d'Ille-et-Vilaine. Un lien communal complète le Morbihan pour Saint-Barthélemy ; son calendrier peut porter sur une seule année. En Loire-Atlantique, le lien dirige vers le site indépendant Vivospot. Les agendas communaux de Bésayes (Drôme) et de Vaugneray et ses environs (Rhône) sont également accessibles par lien direct.

Des agendas touristiques sont aussi proposés pour l'Eure-et-Loir, le Loiret, la Mayenne et la Sarthe. La présence d'un lien départemental ne garantit pas des manifestations dans toutes ses communes.

En Auvergne-Rhône-Alpes, des liens complémentaires concernent la Drôme, le Puy-de-Dôme, la Savoie et la Haute-Savoie ; pour cette dernière, Haute-Savoie Tourisme est un site privé édité par SITAXA. L'agenda Porte Sud Ardèche concerne un territoire local, pas tout le département.

En Occitanie, l'agenda de la FCF recense les manifestations de ses adhérents, sans couvrir tous les comités des fêtes. En Provence-Alpes-Côte d'Azur, des liens donnent accès aux agendas des Alpes-de-Haute-Provence, du Var et du Vaucluse, à l'agenda communal de Saint-Saturnin-lès-Avignon, ainsi qu'à celui de Nice Côte d'Azur, limité à une partie des Alpes-Maritimes.

Des liens directs concernent également l'Aube, la Marne, le Nord, l'Oise et la Seine-Maritime ; leurs résultats et leur couverture dépendent de chaque site.

En Nouvelle-Aquitaine, des liens départementaux dirigent vers les agendas touristiques de Corrèze, Gironde et Vienne, ainsi que vers le site indépendant Découverte pour la Charente-Maritime, le Lot-et-Garonne et les Pyrénées-Atlantiques.

Des liens directs concernent aussi le Maine-et-Loire, la Meurthe-et-Moselle et les Vosges. Pour la Côte-d'Or, l'Indre, l'Indre-et-Loire, le Loir-et-Cher, la Nièvre, la Saône-et-Loire et l'Yonne, ils mènent au site indépendant Vivospot.

La Côte-d'Or dispose également d'un lien vers l'agenda du Département et d'un autre vers celui de la Ville de Dijon. Ce dernier est local et ne couvre pas tout le département.

En Île-de-France, des liens départementaux concernent l'Essonne et la Seine-et-Marne, une sélection de fêtes en Seine-Saint-Denis, et les pages du site indépendant Vivospot pour le Val-d'Oise et les Yvelines.

Des agendas complémentaires couvrent l'Isère, la Loire et l'Hérault ; la sélection de l'Ain concerne les 15 prochains jours. Pour les Hautes-Alpes, le lien dirige vers le site indépendant Vivospot.

En outre-mer, les agendas du sud de la Martinique et de l'ouest de La Réunion complètent ceux du nord. Saint-Pierre-et-Miquelon dispose d'une sélection de grands événements ; la Polynésie française et la Nouvelle-Calédonie proposent des agendas touristiques.

L'office de tourisme de l'est de La Réunion propose également un agenda limité aux communes de l'est de l'île.

L'office de tourisme de Marie-Galante et Vivre à SPM proposent des agendas locaux ; pour Saint-Martin, le guide privé Escape présente une sélection d'événements pour 2026, à vérifier auprès des organisateurs.

En Guyane, le site Agenda Culturel propose un accès complémentaire à des sorties culturelles, dont certaines payantes. Il ne couvre pas nécessairement toutes les communes ou manifestations.

Les Hauts-de-Seine et le Val-de-Marne disposent aussi de liens touristiques ; pour l'Eure, le Rhône et la Haute-Corse, les liens mènent respectivement au média local Deux-Sept et au site indépendant Vivospot.

L'agenda touristique de l'Alsace concerne le Bas-Rhin et le Haut-Rhin ; ceux de la Haute-Garonne et de Paris complètent les liens locaux. Pour le Cher et les Bouches-du-Rhône, les liens mènent au site indépendant Vivospot.

Les liens sont regroupés par région, et par territoire pour l'outre-mer, afin de faciliter leur parcours.

Le panneau « France entière » est fermé au chargement ; il contient les filtres et tous les liens. Le raccourci d'une commune ouvre ce panneau sur son département.

Un menu permet de choisir une région ou un groupe ; ce choix remplace le texte du filtre. Le filtre recherche les noms affichés des liens, sans tenir compte des accents ; les tirets et les apostrophes peuvent être remplacés par des espaces. Saisir le nom complet d'un groupe affiche uniquement ses liens, même si d'autres territoires portent un nom semblable. Un numéro de département reconnu (par exemple `63`, `2A` ou `971`) recherche son nom à partir de la liste locale des départements ; le numéro reste dans le champ et le nom recherché est indiqué. Cette recherche affiche les liens dont le territoire indiqué correspond exactement au département et certains liens explicitement associés, notamment des agendas de villes, de Franche-Comté et d'Alsace. Les liens locaux ne concernent qu'une partie du département et d'autres agendas qui le couvrent ne sont pas forcément trouvés. La recherche ne consulte pas les sites externes et ne recherche ni leurs événements ni toutes les communes qu'ils couvrent : pour un village, essayer aussi le nom de sa région ou de son département. Effacer le filtre réaffiche tous les liens sans modifier les autres recherches ou la saisie.

Le fichier est un tableau JSON. Exemple **fictif**, à remplacer entièrement :

```json
[
  {
    "titre": "Atelier exemple",
    "commune": "Ville-exemple",
    "categorie": "atelier",
    "date": "2027-06-15",
    "lieu": "Lieu fictif",
    "description": "Exemple inventé, pas un événement réel."
  }
]
```

La date est au format `AAAA-MM-JJ`, sans heure. Les catégories acceptées sont `rencontre`, `atelier` et `brocante`. Tous les champs sont obligatoires ; la liste est limitée à 1 000 événements. En cas de fichier invalide ou inaccessible, l'interface indique l'erreur et ne présente pas une liste vide comme un succès. Prévoir des copies de sécurité manuelles du fichier avant de le modifier.

Les contrôles locaux se lancent avec `node --test agenda-independant\test\agenda.test.js` depuis la racine du dépôt. Les parcours navigateur nécessitent Edge ou Chrome ; leur absence est indiquée par un test ignoré.
