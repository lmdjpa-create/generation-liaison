# Démonstration locale des comptes

L'administration propose un lien vers une copie locale de l'application, séparée
du site et de sa base de données. Elle affiche les véritables interfaces, avec
des comptes fictifs : senior, résident, aidant, tuteur, intervenant,
établissement, soignant et administrateur. Ne saisissez aucune donnée réelle.
Les liens externes peuvent quitter la démonstration.

Le tuteur fictif est associé à deux profils afin de tester leur sélection et
les tâches propres à chacun. Les changements effectués restent dans la base
temporaire, y compris les demandes de retrait.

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
