# Agenda indépendant : consultation locale

Cette version est limitée à une consultation sur l'ordinateur qui l'exécute. Aucun événement n'est fourni. Le serveur ne se connecte ni au site Génération Liaison ni au service d'entraide, et écoute uniquement sur `127.0.0.1:3210`. Ne pas l'exposer via un proxy ou sur Internet : comptes, dépôt en ligne, modération, sauvegarde et protection d'un service public ne sont pas implémentés. Les pages de démonstration restent distinctes et ne publient aucun événement.

Une version publique distincte, en lecture seule, peut être construite avec `node agenda-independant\construire-public.js` depuis la racine. Elle produit uniquement `docs\index.html`, `docs\consultation.css` et `docs\public.js` pour un hébergement statique, sans fichier de données locales ni serveur d'écriture. Les recherches sont envoyées directement par le navigateur aux sources sélectionnées : celles-ci reçoivent la recherche et l'adresse IP du visiteur. Aucun ajout, compte ou inscription n'est proposé. La disponibilité des API et leur autorisation d'accès depuis le navigateur peuvent évoluer. Reconstruire ces fichiers avant toute publication après modification des liens ou des sources.

La page publique indique son titre, sa description et son adresse canonique `https://lmdjpa-create.github.io/generation-liaison/` pour les moteurs de recherche. Si l'adresse publique change, adapter l'adresse canonique dans `public.html` puis reconstruire la page. Les pages locales restent exclues de l'indexation. Après publication, le propriétaire peut vérifier cette adresse dans [Google Search Console](https://search.google.com/search-console), avec une propriété de type « préfixe de l'URL », puis utiliser l'inspection d'URL pour demander son indexation. Google ne garantit ni l'indexation, ni le classement, ni un délai ; les recherches dynamiques par commune ne constituent pas des pages d'événements indexables.

Avec Node.js 24 ou supérieur :

```powershell
cd agenda-independant
node serveur.js
```

Ouvrir `http://127.0.0.1:3210/`. Arrêter le serveur avec Ctrl+C. Au premier démarrage, `data\evenements.json` est créé vide, sans écraser un fichier existant ; ce dossier est ignoré par Git. Une personne utilisant cet ordinateur peut ajouter un événement depuis le formulaire après vérification. Il n'y a pas d'authentification locale : toute personne ayant accès au serveur local peut lire et ajouter des informations. Ne saisir que des informations destinées à être affichées. Aucun événement n'est téléchargé automatiquement.

Les événements locaux peuvent être modifiés ou supprimés depuis la page ; une confirmation est demandée avant suppression. Pour une édition manuelle du fichier, arrêter le serveur et ne pas éditer le fichier pendant qu'il fonctionne. Pour les modifications faites depuis plusieurs onglets, une version de la liste évite d'écraser une modification concurrente : en cas de conflit, actualiser la liste avant de réessayer et reprendre les modifications d'un événement. Ce mécanisme ne protège pas contre un autre programme modifiant le fichier pendant l'enregistrement.

La recherche des événements enregistrés sur cet ordinateur accepte une commune, une catégorie, des dates de début et de fin inclusives et un filtre à partir d'aujourd'hui selon la date locale. Ces critères peuvent se combiner et portent sur toute la liste locale. « Effacer les filtres » les remet tous à zéro sans modifier les événements ni le formulaire d'ajout.

Les résultats sont présentés en lignes, avec la commune en évidence, et regroupés par jour lorsque la source indique une seule journée. Le titre d'un événement issu d'une source ouvre celle-ci dans un nouvel onglet. Les crédits et dates de mise à jour des résultats se trouvent dans un volet sous la liste. Les périodes multiples ou imprécises restent dans un groupe distinct pour éviter de supposer des dates. Pour les sources paginées, ce regroupement et cet ordre concernent uniquement la page affichée.

Les périodes nationales mal formées, impossibles ou inversées sont affichées telles que fournies, avec la mention « à vérifier », au lieu d'être présentées comme des dates valides.

Pour les collectivités, des horaires mal formés ou inversés sont regroupés parmi les dates à vérifier, sans modifier les bornes fournies par la source.

Sur l'agenda public, modifier la commune, le type ou la source d'une recherche efface ses anciens résultats et permet de relancer immédiatement la recherche, sans attendre la réponse précédente. La requête devenue obsolète est annulée et une réponse arrivée malgré tout n'est pas affichée. Les délais des sources restent appliqués. Les filtres de dates de la recherche nationale continuent à s'appliquer immédiatement à la page déjà chargée.

Si les dates sont incomplètes ou inversées, les résultats et leur pagination restent masqués jusqu'à correction, sans perdre la page chargée.

Si la date de fin est passée alors que le filtre des événements en cours ou à venir est actif, un message explique comment modifier ce choix.

Sur l'agenda public, « Effacer les filtres de dates » remet à zéro les deux dates et la case des événements en cours ou à venir, sans modifier la commune, le type ou la page chargée et sans relancer de requête.

La recherche de communes permet aussi de modifier le nom ou le département pendant une requête et de la relancer immédiatement : les anciennes propositions ne réapparaissent pas.

Sur l'agenda public, trois emplacements indiquent que la publicité est en préparation : après la recherche nationale, entre les agendas des collectivités et les autres agendas, puis après la liste des autres agendas. Une balise AdSense passive est préparée pour la validation du site, mais aucun script publicitaire, cookie ou suivi n'est activé. La diffusion exige notamment l'approbation du site et la configuration du consentement et de la confidentialité.

La recherche DATAtourisme, placée en premier, transmet la commune et le type recherchés à l'API tabulaire publique de data.gouv.fr, sans compte ni clé. Elle parcourt les lignes dont la commune ou le code postal contient le texte recherché dans l'export national des fêtes et manifestations, par pages de 25 et dans la limite de 100 pages. Ainsi, rechercher « Paris » peut aussi renvoyer « Le Touquet-Paris-Plage » : vérifier la commune affichée. Le filtre brocantes correspond aux catégories `GarageSale` et `BricABrac` de DATAtourisme ; le classement de la source peut être incomplet. Les filtres de dates en cours ou à venir et de période personnalisée s'appliquent uniquement à la page affichée ; ils se combinent si les deux sont utilisés. La date du jour est celle de l'ordinateur, et les résultats dont les périodes sont non interprétables et sans correspondance connue sont masqués et comptés. Une période qui chevauche les dates recherchées ne prouve pas une manifestation chaque jour : les dates et les lieux doivent être revérifiés. Les informations affichées portent le nom du producteur, la date de mise à jour et un lien vers la source. Les résultats incomplets sans ces éléments sont ignorés et comptés. Les données sont réutilisées sous [Licence Ouverte 2.0](https://www.datatourisme.fr/utiliser-les-donnees/) ; aucune donnée de brocantes.org ou vide-greniers.org n'est copiée. L'API peut changer ou être indisponible.

Les raccourcis « Aujourd'hui » et « Ce week-end » remplissent les dates de la période en fonction de l'heure locale de l'ordinateur. Le week-end est le samedi et le dimanche de la semaine courante, y compris le samedi déjà passé si l'on est dimanche. « Effacer les dates » vide seulement les deux dates ; la case « en cours ou à venir » reste inchangée.

Pour retrouver une petite commune ou distinguer des noms identiques, ouvrir « Préciser un village ou une commune homonyme » : ce formulaire facultatif consulte, uniquement après action, le [répertoire officiel des communes](https://geo.api.gouv.fr/decoupage-administratif/communes), à partir d'un nom ou d'un code postal, et éventuellement d'un département choisi dans la liste. Cette liste locale provient du [répertoire officiel des départements](https://geo.api.gouv.fr/decoupage-administratif/departements), consulté le 5 décembre 2026 ; elle n'est pas actualisée automatiquement. Le filtre concerne le répertoire des communes, pas l'ensemble des événements d'un département. Il propose au maximum 10 communes : préciser la recherche si nécessaire. Choisir une commune et son code postal prépare la recherche DATAtourisme, sans la lancer ni enregistrer d'événement. La source est alors interrogée par code postal et chaque page est filtrée localement sur le nom exact et le code choisi. Le total indiqué concerne toutes les correspondances du code postal, pas seulement la commune choisie : consulter les autres pages, même si la page affichée est vide. Un résultat absent ne prouve pas qu'aucun événement n'existe dans le village ; la couverture et l'actualisation dépendent des producteurs.

Après sélection, si le département est reconnu dans la liste locale, « Voir les liens du département de cette commune » applique son numéro au filtre des autres agendas et y place le curseur. Le code officiel de département est utilisé lorsqu'il est disponible ; sinon, son nom est recherché dans la liste locale. S'il n'est pas reconnu, un message invite à chercher les liens par nom de territoire. Une confirmation est demandée avant de remplacer un filtre différent déjà renseigné ; « Rétablir le filtre précédent » permet de revenir à celui-ci, tant que le filtre n'a pas été modifié manuellement. Ce choix ne lance pas de recherche DATAtourisme et n'ouvre pas de site externe. Modifier ensuite la commune saisie annule la sélection et masque ce raccourci.

Un résultat ne s'enregistre jamais automatiquement : « Préparer un ajout local » remplit le formulaire après confirmation si une saisie est déjà en cours. Choisir explicitement une date comprise dans une période interprétable, vérifier les informations et compléter notamment le lieu s'il manque, puis enregistrer. La copie représente une seule journée, même si la source indique plusieurs jours ou périodes ; une date déjà enregistrée pour la même source ne peut être ajoutée une deuxième fois. Un résultat sans période interprétable ne peut pas être préparé. La copie conserve dans le fichier son producteur, sa date de mise à jour, son lien, ses périodes d'origine et la licence ; ces mentions restent affichées après modification. Elle ne se met pas automatiquement à jour lorsque la source change. Les anciens événements sans provenance restent utilisables.

La section « Agendas des collectivités » interroge, au choix et sans clé, les API publiques de [Nantes Métropole](https://data.nantesmetropole.fr/explore/dataset/244400404_agenda-evenements-nantes-metropole_v3/), de la [Ville de Paris](https://opendata.paris.fr/explore/dataset/que-faire-a-paris-/), de [Bordeaux Métropole](https://datahub.bordeaux-metropole.fr/explore/dataset/met_agenda/), de la [Région Occitanie](https://data.laregion.fr/explore/dataset/agendas-participatif-des-sorties-en-occitanie/) et du [Frontonnais](https://data.haute-garonne.fr/explore/dataset/agenda-du-frontonnais/), qui comprend dix communes. La recherche transmet la commune à la seule source sélectionnée, par pages de 25 et dans la limite de 100 pages. Par défaut, la source filtre les événements dont la date de fin est aujourd'hui ou ultérieure, selon la date locale ; on peut désactiver ce filtre et relancer la recherche. Le filtre brocantes s'appuie sur le titre et les mots-clés de la collectivité et n'est pas exhaustif. Les résultats peuvent être anciens ou dupliquer DATAtourisme ; vérifier l'événement auprès de la source. Les premières et dernières dates sont des bornes et ne prouvent pas que l'événement a lieu tous les jours entre les deux. En Occitanie, la date de mise à jour affichée est celle du jeu de données, pas de l'événement. Les résultats et leur attribution sont affichés mais ne sont pas enregistrés localement. Nantes, l'Occitanie et le Frontonnais utilisent la Licence Ouverte 2.0, Bordeaux la Licence Ouverte et Paris la licence ODbL : leur réutilisation exige de respecter les conditions propres à chaque jeu. Les images et coordonnées des contributeurs ne sont pas demandées.

La [Région des Pays de la Loire](https://data.paysdelaloire.fr/explore/dataset/agenda-culture-de-la-region-des-pays-de-la-loire/) propose également un agenda, sous Licence Ouverte 2.0, limité aux manifestations soutenues par la Région. L'agenda d'origine, la date de mise à jour de l'événement et le lien fourni par la source sont affichés ; un lien hors OpenAgenda est remplacé par le lien vers le jeu de données. Les résultats sont consultés sans enregistrement et ne représentent pas tous les événements de la région.

L'[agenda Cultures en Haute-Garonne](https://data.haute-garonne.fr/explore/dataset/evenements-publics/) réunit une sélection d'événements culturels du département sous Licence Ouverte 2.0, sans prétendre couvrir toutes les manifestations. L'agenda d'origine, la date de mise à jour et un lien OpenAgenda sont affichés ; un lien non sûr est remplacé par le lien vers le jeu de données. Les résultats restent en consultation seule.

L'[agenda du Bassin Auterivain](https://data.haute-garonne.fr/explore/dataset/agenda-du-bassin-auterivain/) rassemble des événements de la communauté de communes, sous Licence Ouverte 2.0. Il peut recouper les autres agendas ; ses résultats restent en consultation seule avec leur agenda d'origine, leur date de mise à jour et leur lien OpenAgenda, ou à défaut le lien vers le jeu de données.

L'[agenda d'Orléans Métropole](https://data.orleans-metropole.fr/explore/dataset/agenda-orleans-metropole/) couvre des événements des communes de la métropole, sous Licence Ouverte 2.0. Les résultats restent en consultation seule avec leur agenda d'origine, leur date de mise à jour et leur lien OpenAgenda, ou à défaut le lien vers le jeu de données. Leur présence et leur actualité dépendent des contributeurs.

L'[agenda de Clermont-Ferrand](https://opendata.clermontmetropole.eu/explore/dataset/agenda-vcf/) rassemble une sélection d'événements sur le territoire clermontois, sous Licence Ouverte 2.0. Les résultats indiquent le propriétaire de la donnée, la date de modification et un lien vers le jeu de données ; ils restent en consultation seule. Les dates indiquées sont des bornes : vérifiez les jours et horaires auprès de la source, notamment pour les événements récurrents. La couverture et la mise à jour ne sont pas garanties.

La section « Consulter d'autres agendas » propose des liens vers des sites tiers nationaux, locaux et régionaux, notamment pour les quatre départements de Franche-Comté, les Pays de la Loire, Lille, Lyon, Marseille, Rennes, Strasbourg, la Corse et l'outre-mer. Les agendas du Berry et du Val de Loire ne couvrent pas nécessairement tout le Centre-Val de Loire ; Découverte Nouvelle-Aquitaine, Agenda Corsica et KLF sont des sites indépendants. L'agenda indépendant [Allez, on sort !](https://allezonsort.fr/) réutilise notamment DATAtourisme : ses résultats ne sont donc pas nécessairement différents. Le [catalogue e-SPRIT des Pays de la Loire](https://data.paysdelaloire.fr/explore/dataset/234400034_070-002_offre-touristique-fetes_et_manifestations-rpdl/) comprend fêtes et brocantes ; ses données sont sous ODbL et restent consultées directement sur le portail régional, sans extraction par notre application. Ce sont des accès directs, pas des sources intégrées à la recherche : aucun contenu n'est copié, aucune requête n'est envoyée à ces sites avant ouverture volontaire et leurs propres conditions s'appliquent. Leur couverture, leur actualité et leur disponibilité ne sont pas garanties ; notamment les liens d'Ajaccio, du nord de la Martinique et du nord de La Réunion ne couvrent pas nécessairement leur région entière. L'export national DATAtourisme ne garantit pas non plus des résultats pour chaque commune ou territoire.

Les sites indépendants Samedis et OuChiner réutilisent notamment DATAtourisme : leurs résultats peuvent donc recouper notre recherche nationale. L'agenda des musées départementaux de l'Isère est proposé en lien direct : son jeu ouvert décrit les horaires en texte libre et n'est pas intégré comme recherche de dates ici.

Des agendas départementaux sont également accessibles directement pour l'Allier, le Cantal, la Haute-Loire, le Calvados, la Manche, l'Orne, la Creuse, les Deux-Sèvres, la Dordogne, la Haute-Vienne, les Landes, l'Ariège, l'Aude, l'Aveyron, le Gard, le Gers, les Hautes-Pyrénées, le Lot, la Lozère, les Pyrénées-Orientales, le Tarn, le Tarn-et-Garonne, les Ardennes, la Haute-Marne, la Meuse, la Moselle, l'Aisne, le Pas-de-Calais, la Somme et la Vendée, ainsi qu'un agenda indépendant pour Mayotte. L'agenda du Sud Charente est limité à une partie du département. Ces liens peuvent se recouper avec d'autres sources et ne garantissent pas la présence d'événements dans chaque commune.

Des liens complémentaires couvrent les Terres de Corrèze, les Terres d'Aveyron et les événements annoncés par la commune de Bachy dans le Nord ; les deux premiers ne représentent qu'une partie de leur département.

En outre-mer, Guadeloupe.net est un site indépendant : son agenda culturel propose une sélection de sorties. En Nouvelle-Calédonie, l'agenda du mois de Sud Tourisme concerne la province Sud uniquement.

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

Un menu permet de choisir une région ou un groupe ; ce choix remplace le texte du filtre. Le filtre recherche les noms affichés des liens, sans tenir compte des accents ; les tirets et les apostrophes peuvent être remplacés par des espaces. Saisir le nom complet d'un groupe affiche aussi tous ses liens départementaux. Un numéro de département reconnu (par exemple `63`, `2A` ou `971`) recherche son nom à partir de la liste locale des départements ; le numéro reste dans le champ et le nom recherché est indiqué. Cette recherche affiche les liens dont le territoire indiqué correspond exactement au département et certains liens explicitement associés, notamment des agendas de villes, de Franche-Comté et d'Alsace. Les liens locaux ne concernent qu'une partie du département et d'autres agendas qui le couvrent ne sont pas forcément trouvés. La recherche ne consulte pas les sites externes et ne recherche ni leurs événements ni toutes les communes qu'ils couvrent : pour un village, essayer aussi le nom de sa région ou de son département. Effacer le filtre réaffiche tous les liens sans modifier les autres recherches ou la saisie.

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
