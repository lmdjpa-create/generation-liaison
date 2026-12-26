# Démonstration locale des comptes

Dans le compte Entreprise / résidence, « Gérer les accès résidents » propose
la chambre, l’étage et l’aile facultatifs à la création, puis leur modification
pour chaque résident. Les indications apparaissent à côté du nom dans les
comptes autorisés. Ce panneau présente aussi l’historique en lecture seule des
consultations du carnet de liaison : nom, rôle, date et heure de Paris, sans
bouton de suppression. Une ouverture autorisée du carnet via le compte
Soignant en établissement enregistre une consultation dans la base locale.
Ne tester qu’avec les comptes synthétiques ; ce carnet réel et son historique
sont distincts de la maquette « Carnet de santé fictif ». La suppression de
l’environnement de démonstration supprime sa base ; elle ne simule pas une
conservation réglementaire.

L'administration propose un lien vers une copie locale de l'application, séparée
du site et de sa base de données. Elle affiche les véritables interfaces, avec
des comptes fictifs : senior, résident, aidant, tuteur, intervenant,
établissement, soignant et administrateur. Ne saisissez aucune donnée réelle.
Les liens externes peuvent quitter la démonstration.

Chaque compte du sélecteur possède une même adresse entièrement fictive,
obligatoire pour l'ouverture de l'espace depuis ce sélecteur. Cette adresse
est enregistrée dans la base temporaire lors de la création des comptes ; elle
ne sert pas au GPS et n'impose aucune adresse aux comptes réels existants.

La maquette « Retrouver une personne » est réservée aux comptes fictifs aidant,
tuteur approuvé et directeur actifs, après vérification de la session et de
l'environnement local. Elle propose une position inventée ou indisponible, sans
GPS, carte réelle, suivi, notification ni enregistrement de position. Ce n'est
pas un dispositif de recherche utilisable en cas de disparition réelle.
L'écran simule une recherche lancée par un aidant ou directeur puis son arrêt ;
il n'envoie aucune alerte. Un plan imaginaire peut être affiché pendant une
recherche fictive : ce n'est pas une carte réelle.
La recherche simulée manuellement reste distincte d'une demande fictive du
senior ; une nouvelle demande prend le relais si elle apparaît pendant le
scénario manuel. Les modifications sans lien avec la recherche affichée ne
suppriment pas sa position imaginaire.
Le parcours réel est séparé : `app-mobile.html#retrouver-personne`, avec un
compte connecté, un accord individuel et des destinataires associés choisis
par la personne. La personne partage explicitement sa position depuis une
page visible ; aucune recherche ne déclenche le GPS à distance. La dernière
position reçue indique son heure et sa précision, sans garantie d'exactitude
ou de disponibilité. La page fictive offre un lien vers ce parcours mais ne
transforme pas ses choix locaux ni ses coordonnées inventées en données réelles.
L'administration future devrait disposer d'un compteur de personnes ayant
utilisé le dispositif et de l'état des alertes, sans identité ni position,
avec notification au déclenchement et à la clôture. La durée entre ces deux
événements est une durée d'alerte, pas une mesure du temps d'intervention.
Ces statistiques et notifications ne sont pas encore disponibles.
Dans l'administration fictive, la rubrique « Vérifier les espaces » indique
seulement si une demande fictive est en cours sur ce navigateur. Elle
n'affiche ni identité ni position et ne compte pas les recherches manuelles.
Ce témoin n'est ni une notification ni une mesure d'activité réelle.
Il n'est affiché qu'après validation de l'accès administrateur fictif par
le serveur local, y compris le code de sécurité.
Elle compte également les comptes fictifs différents dont une demande est
observée pendant l'ouverture de l'onglet et mesure cette période
d'observation. Si une demande était déjà en cours à l'ouverture, la mesure
commence à ce moment-là : ce n'est pas sa durée complète ni un temps
d'intervention. Ces valeurs et les identifiants fictifs nécessaires au
décompte restent en mémoire dans cet onglet et sont effacés au rechargement
ou à la fermeture de la session administrateur fictive ; ils ne constituent
pas un total d'utilisateurs. Si une vérification des droits échoue, le suivi
et ces observations sont également effacés. Après une vérification réussie,
une nouvelle observation commence.
Si son état change pendant que l'administration est ouverte avec la même
session fictive, le message signale le début ou la disparition de la demande.
La disparition peut aussi correspondre au retrait du choix fictif ; aucun
historique ni notification extérieure n'est créé.
Un voyant accompagné d'un texte apparaît aussi dans le menu « Vérifier les
espaces » lorsqu'une demande fictive est en cours ; un état illisible y est
signalé séparément, sans être présenté comme une demande active.
Une région de statut permet aux lecteurs d'écran d'annoncer les changements,
même depuis une autre rubrique. La session administrateur fictive ouverte
depuis le sélecteur est isolée dans son onglet : le senior et l'aidant
peuvent utiliser un autre onglet du même navigateur sans l'interrompre. Les
autres comptes fictifs partagent toujours leur session entre onglets. La
session administrateur réelle conserve son fonctionnement habituel.
Les comptes fictifs senior et résident peuvent accepter ou refuser un choix
simulé au lancement, puis le modifier dans Réglages. Ce choix est mémorisé
seulement dans le navigateur pour chaque compte fictif : il ne constitue pas
un consentement réel et ne commande pas l'accès à la simulation des aidants.
Lorsque le même compte est ouvert dans plusieurs onglets, l'affichage du choix
se met à jour dans les autres onglets dont la session est encore valide.
Un lien « Je suis perdu — simulation » est aussi visible dans l'accueil des
comptes senior et résident fictifs. Il n'envoie aucune alerte et son résultat
peut être consulté dans le scénario de recherche des aidants sur le même
navigateur après acceptation du choix fictif.
Il présente aussi, sur demande, un trajet entièrement imaginaire vers une
maison fictive. Ce dessin ne donne pas d'itinéraire utilisable et ne relève
pas de position réelle ; le lien 112 ouvre le téléphone pour un appel réel.
Les lectures vocales facultatives des explications et du plan fictif ne
démarrent qu'après une action et peuvent être arrêtées ; elles utilisent la
synthèse vocale de l'appareil et peuvent être entendues par les personnes à
proximité.
Les liens locaux de démonstration réagissent également aux modifications de
fragment d’adresse sans rechargement complet. Quitter la rubrique fermée
supprime son panneau fictif visible ; un brouillon non enregistré du carnet
fictif demande confirmation avant abandon. Une vérification commencée puis
abandonnée ne peut plus rouvrir automatiquement la rubrique fictive.
Cette règle protège les deux maquettes contre les réponses réseau tardives :
elle ne crée aucune donnée réelle, ne poursuit aucun suivi et ne garantit
aucun retour du service.

Après acceptation du choix fictif, une demande simulée par le compte senior
reste visible uniquement dans les panneaux de simulation, sans badge d'alerte
fictive sur les espaces Aidant et Directeur. Un identifiant de compte fictif
est conservé localement jusqu'à l'arrêt de la simulation ou au retrait du
choix fictif. Ce n'est ni une notification réelle ni un système de
localisation. Sur un autre navigateur ou appareil, la simulation n'est pas
synchronisée.
Après clôture, le message de confirmation reste affiché dans l'écran courant
sans enregistrer d'historique et ne confirme aucune intervention réelle.
Le senior peut rouvrir le panneau pour vérifier si sa demande fictive est
toujours en cours sur ce navigateur. Son état est aussi actualisé lorsqu'un
autre onglet modifie la simulation, tant que sa session fictive reste valide.
Cela ne confirme aucune prise en charge réelle.

## Avant une mise en service étendue

La simulation ne doit pas être activée comme dispositif réel. Le parcours web
avec partage manuel ne démontre ni un suivi en arrière-plan, ni une
notification externe fiable, ni un service de secours. Une extension à ces
usages nécessite notamment :

- un accord réel, éclairé et révocable, et des contrôles côté serveur limitant
  l'accès aux seules personnes effectivement autorisées ;
- un parcours de déclenchement et de clôture fiable, avec des destinataires
  identifiés, un suivi de réception et une conduite à tenir en cas d'échec ;
- une localisation indiquant son heure et sa précision estimée, avec un état
  explicite si elle est ancienne, indisponible ou refusée ;
- des essais sur les téléphones et traceurs retenus, y compris application
  fermée, absence de réseau, batterie faible et restrictions propres au
  système ; le navigateur seul ne démontre pas ces capacités ;
- une adresse réelle protégée et vérifiée ainsi qu'un itinéraire réel testé ;
  aucune adresse fictive ne doit être utilisée pour guider quelqu'un ;
- des statistiques administratives limitées au nécessaire, sans position ni
  identité affichée, distinguant durée d'alerte et temps d'intervention ;
- une revue de sécurité et de protection des données, des modalités
  d'exploitation et de conservation définies, puis une validation avec les
  personnes concernées avant ouverture.

La transmission automatique aux secours n'est pas disponible ni garantie. Le
lien `tel:112` ouvre seulement l'application téléphonique de l'appareil.

### Points de départ techniques à vérifier

Une base préparatoire désactivée a été ajoutée pour une future fonctionnalité
réelle : consentement révocable, événement, positions horodatées, destinataires
et clôture. Ces routes sont bloquées même si la variable
`LOST_PERSON_REAL_FEATURE_ENABLED=true` est configurée. Le code est incomplet :
il ne garantit notamment pas la notification des destinataires, ni l'arrêt
des enregistrements après retrait du consentement ou des accès.
Les aidants, tuteurs et établissements prévus ne doivent pas être considérés
comme prévenus. Avant toute activation, ces mécanismes devront être terminés,
testés et validés, avec un accord final de mise en service.

L'application possède déjà des associations entre seniors et aidants
(`app_aidant_senior_links`) et suspend une association quand le senior demande
son retrait. Ces associations ne constituent pas un accord de localisation :
un futur dispositif devra vérifier séparément ses propres autorisations et
leur révocation, y compris pour les établissements.

La route existante `/api/emergency-alert` met en file des notifications pour
des aidants présents dans les contacts après confirmation d'une demande
d'appel. Elle ne suit pas une personne et ne vérifie pas qu'un appel a abouti.
Le système de notification dispose de canaux et de tentatives de livraison,
mais une mise en file ne prouve pas qu'un destinataire a reçu ou pris en
charge une alerte. Ces mécanismes ne constituent donc pas, à eux seuls, un
dispositif de recherche opérationnel.

Le projet inclut des composants mobiles et de géolocalisation Capacitor ;
leur présence ne démontre ni le suivi en arrière-plan ni la compatibilité avec
un bracelet. Le matériel, ses conditions de connexion et les plateformes
effectivement prises en charge restent à identifier et à tester. Le modèle de
bracelet ou de traceur n'est pas encore choisi.

Le tuteur fictif est associé à deux profils afin de tester leur sélection et
les tâches propres à chacun. Les changements effectués restent dans la base
temporaire, y compris les demandes de retrait.

Dans « Entreprise / résidence », ouvrez « Messages de l’équipe et de
l’établissement », cochez les résidents ou soignants destinataires, puis
confirmez l’envoi. Seuls les comptes cochés reçoivent le message dans leur
encart de profil ; il expire 24 heures après l’envoi, même marqué comme lu.
Les contacts externes ne sont pas proposés. Une notification peut rester
dans l’historique après l’expiration de cet encart.

Dans « Proche / aidant », le lien « Retrouver une personne » est rouge.
Le carnet de liaison porte le titre « Carnet de la personne suivie »,
avec un seul encadrement arrondi bleu. Le lien vers le carnet de santé
reste explicitement identifié comme une démonstration fictive.

Sur l'ordinateur qui doit consulter les espaces, avec Podman Compose ou Docker
Compose installé, depuis ce dépôt :

```powershell
podman compose -p generation-liaison-demo-local -f compose.demo.yml up --build -d
podman compose -p generation-liaison-demo-local -f compose.demo.yml up -d --no-deps --force-recreate app
```

Le sélecteur est accessible à `http://127.0.0.1:3081/demo-locale.html`.
Le conteneur ne reçoit pas les identifiants de production et son réseau est
interne. La base est temporaire : les données disparaissent si son conteneur
est supprimé. La démonstration n'est pas accessible depuis un autre ordinateur.

Cette copie reflète les fichiers présents dans ce dossier au moment de la
construction, y compris les modifications locales non publiées. Elle ne suit
pas automatiquement le site en ligne : pour voir une nouvelle version, il
faut d'abord disposer des fichiers correspondants dans ce dossier, puis
relancer les deux commandes ci-dessus. La seconde remplace uniquement le conteneur
applicatif pour garantir que la nouvelle image est utilisée ; la recréation
éventuelle de la base peut effacer les données fictives.
