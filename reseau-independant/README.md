# Réseau indépendant : version locale en préparation

Cette première version fonctionne uniquement sur l'ordinateur qui l'exécute. Elle n'est pas un service en ligne : ne pas exposer le serveur via un proxy ou sur Internet.

Avec Node.js 24 ou supérieur, depuis la racine du dépôt :

```powershell
node reseau-independant\serveur.js
```

Ouvrir `http://127.0.0.1:3220/`. Le réseau possède sa propre base SQLite dans `reseau-independant\data\`, ignorée par Git, et ses propres comptes ; il n'utilise pas les comptes de Génération Liaison. Les jetons restent dans la mémoire de l'onglet. La connexion directe avec Génération Liaison n'est pas disponible.

Pour créer un administrateur local, créer d'abord son compte depuis la page, puis exécuter sur cet ordinateur :

```powershell
node reseau-independant\promouvoir-admin.js adresse@example.fr
```

L'administration valide ou retire les publications et traite les signalements. Les publications sont masquées jusqu'à validation. Un message peut relever de la vie locale ou des professionnels ; le fil d'accueil permet de filtrer ces deux catégories et de rechercher un mot, une commune ou un pseudo parmi tous les messages publiés, sans distinction d'accents. Les résultats s'affichent des plus récents aux plus anciens par groupes de 100, avec un bouton pour en afficher davantage. Les messages existants restent classés en vie locale. Le fil d'accueil intègre trois exemples vidéo fictifs muets, indépendants des filtres et de la recherche, navigables par défilement ou avec les boutons, et à lecture volontaire. L'envoi, le stockage et la modération de vidéos des utilisateurs ne sont pas disponibles.

Dans le menu, le bouton « Votre compte du réseau » est replié par défaut ; il donne accès à la connexion et, une fois connecté, à la publication et à la déconnexion.

La navigation ouvre l'agenda public dans un nouvel onglet. Le service distinct de troc et de dons, ainsi que les annonces de services rémunérés entre voisins, restent en préparation : aucun dépôt, contact, paiement ou réservation n'est proposé depuis le réseau.

Des emplacements publicitaires en préparation apparaissent au début du fil puis avant chaque publication suivant un groupe de dix. Ils ne diffusent aucune publicité et ne pratiquent aucun suivi.
Un lien en bas du fil permet de revenir au début des publications sans les recharger.

Les listes de modération affichent chacune au maximum 100 éléments, sans pagination. Les données restent locales, sans sauvegarde automatique. Cette version ne propose ni vérification d'adresse e-mail, ni récupération du mot de passe, ni fédération de comptes, ni messagerie, ni suppression de compte ou de ses publications par leur auteur. Les contrôles de texte ne remplacent pas la modération humaine.

L'aperçu précédent reste ouvert sans être rechargé : son serveur utilise encore les anciens fichiers `application.html`, `application.js` et `application.css`. Un nouveau lancement sert les fichiers `application-v2` ; les deux versions sont conservées pour ne pas interrompre une éventuelle saisie.

Une ouverture en ligne nécessite notamment un hébergement indépendant, un stockage persistant et des sauvegardes testées, une origine HTTPS, des quotas adaptés au proxy, une vérification d'e-mail, des procédures de récupération et de modération, une politique de confidentialité et une vérification de sécurité. Aucun de ces éléments n'est configuré ici. Ne pas utiliser cette version pour de vraies données personnelles.
