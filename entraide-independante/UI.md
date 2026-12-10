# Interface autonome

L'interface fonctionne avec le backend de ce dossier : `npm start`, puis `http://127.0.0.1:3100`. Le pilote reste désactivé sans `ENABLE_LOCAL_EXCHANGE=true`. Aucune mise en ligne n'est effectuée.

Les styles et scripts sont contenus dans `index.html` et utilisent les routes du serveur autonome. Aucune dépendance, police distante, régie publicitaire ou script externe n'est chargée.

## Parcours

- Annonces approuvées consultables sans compte, recherche par mots, commune et type sur l'ensemble des annonces visibles, pagination et actualisation. Les raccourcis « Tout voir », « Dons » et « Troc » appliquent aussi les mots et la commune saisis. Chaque carte permet de filtrer par sa commune, en conservant les mots et le type saisis ; la recherche de commune peut aussi inclure des noms proches. Les filtres sont regroupés et les annonces présentées en cartes adaptées aux petits écrans. Le bouton de dépôt dirige vers le compte tant que les conditions de participation ne sont pas remplies, puis vers le formulaire ; il disparaît lorsque le pilote est indisponible. Aucune identité de donneur n'est inférée depuis une annonce.
- Inscription gratuite ou connexion à un compte **indépendant**. Consentement distinct pour l'inscription et la participation volontaire. Le mot de passe et l'email Génération Liaison ne sont jamais récupérés.
- Changement du mot de passe indépendant après vérification de l'ancien ; confirmation du nouveau mot de passe et déconnexion de toutes les sessions. Si l'envoi est configuré, vérification de l'email puis récupération en cas d'oubli par code à usage unique ; seule une adresse déjà vérifiée est récupérable. Sans configuration d'envoi, ces fonctions restent indisponibles.
- Dépôt après contrôle explicite des textes ; modification par l'auteur tant que l'annonce est en attente, retrait par auteur, signalement à l'équipe. Une modification concurrente impose une actualisation ; une annonce publiée ne peut être modifiée.
- Demande de contact sans message initial. Le titre de l'annonce reste identifiable indépendamment des filtres de recherche, tant qu'il peut être montré à la personne. Le destinataire seul accepte/refuse ; chaque partie peut fermer définitivement le contact.
- Messages et informations du donneur consultables uniquement dans un contact accepté. Alias/détails partagés volontairement avec ce seul demandeur ; téléphone/email facultatifs, saisis manuellement et jamais préremplis depuis le compte. Seules les valeurs effectivement renvoyées par l'API sont affichées.
- Après actualisation des demandes, un badge indique les messages reçus non lus pour chaque contact disponible. Ouvrir ou actualiser la conversation confirme uniquement les messages affichés ; un nouvel arrivant reste non lu. Pas de notification externe ni d'accusé de lecture communiqué à l'autre personne.
- Une nouvelle soumission remplace le partage ; les coordonnées laissées vides ne sont pas transmises et sont retirées par le backend. La révocation supprime tout le partage ; la fermeture efface également les messages.
- Modération montrée uniquement aux comptes `admin`, avec contrôle serveur conservé. Approbation après case de contrôle humain obligatoire et vérification de la version lue : si l'auteur modifie l'annonce, le modérateur doit l'actualiser et la relire. Retrait, consultation des instantanés signalés, résolution/classement avec note obligatoire.
- « Comptes de l’entraide » : consultation paginée, recherche par email et suspension ou réactivation des membres, sans modification de rôle ni accès aux comptes Génération Liaison. La suspension révoque les sessions et suspend annonces et contacts ; après réactivation, une nouvelle modération des annonces est nécessaire. Cette administration reste accessible aux administrateurs autonomes lorsque le pilote dons/troc est désactivé. La liste et la recherche sont effacées à la déconnexion, à l’expiration ou à la perte des droits, y compris face à une réponse tardive.
- Départ volontaire du pilote et suppression du compte après confirmation. Erreurs explicites et accessibles, limites et statut désactivé affichés.

Les jetons restent uniquement dans la mémoire de l'onglet : ni cookie, stockage navigateur, URL ni lien externe. Un rechargement nécessite une connexion. Déconnexion/expiration effacent immédiatement la vue et les brouillons privés ; une réponse arrivée tardivement ne peut pas repeupler une autre session. Les textes de l'API sont insérés par `textContent`, jamais comme HTML.

Les trois rubriques comportent le lien demandé `https://generation-liaison.fr/`, distinct d'un emplacement **« Publicité · en préparation »**. Aucune publicité réelle, cookie, suivi ou fournisseur supposé. Réseau social et agenda restent indisponibles ; la fédération avec Génération Liaison est explicitement non opérationnelle.

Les pages locales séparées `reseau-independant\index.html` et `agenda-independant\index.html` sont des maquettes non publiées. L'agenda propose une démonstration locale de recherche par commune fictive et catégorie : les trois exemples sont inventés, aucune saisie n'est transmise ou conservée et aucun événement réel ni inscription n'est disponible. Le réseau propose un fil fictif, un aperçu de texte et des réactions uniquement dans la page : rien n'est partagé ni conservé au rechargement.

Un agenda local distinct permet également de consulter et d'ajouter des événements sur l'ordinateur, sans serveur accessible au public. Il n'implémente pas les comptes, le dépôt en ligne, la modération ou les inscriptions ; voir `agenda-independant\README.md`.

## Tests

```powershell
cd entraide-independante
node --test test\ui.test.js
# Ensemble des tests UI et backend :
npm test
```

Tests du navigateur réel via le protocole Chromium, avec uniquement les modules natifs Node. Edge/Chrome installé est détecté sous Windows ; sinon préciser `ENTRAIDE_BROWSER_PATH`. Les tests navigateur sont explicitement ignorés si aucun exécutable n'est disponible, pas remplacés par des tests simulés.

Les parcours utilisent un vrai serveur HTTP et SQLite en mémoire, des comptes fictifs, des clics/saisies du navigateur et les dialogues de confirmation natifs. Tests : consultation anonyme, consentements requis, modération, téléphone/email volontaires, messages, refus, révocation, réponse privée tardive après déconnexion, signalement et traitement, retrait, départ/suppression, affichage mobile, statut désactivé, panne réseau et affichage inerte de textes HTML malveillants. Les fenêtres headless et profils de test sont fermés et supprimés après exécution.

Le parcours des comptes administratifs vérifie aussi 202 comptes paginés, l’absence d’édition des rôles, l’absence d’appel à cette API pour un membre, l’effacement après déconnexion même si une réponse est retardée, et la révocation des droits administratifs.
