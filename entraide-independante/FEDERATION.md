# Fédération entrante : bloquée, non opérationnelle

## État réel

**Aucune fédération n'est implémentée ou activable dans cette version.** Les comptes locaux, données, sessions et droits de l'entraide restent indépendants. Les API de statut indiquent `federation.status = "not_available"`. Aucun bouton ne prétend connecter un compte Génération Liaison.

Les liens publics/administratifs configurables ne sont que des liens : ils ne transfèrent ni mot de passe, ni jeton, ni identité, ni privilège. Aucun changement des liens ou routes administratives actuels n'est nécessaire.

## Blocages vérifiés dans le dépôt

1. **Pas de fournisseur d'identité standard.** `auth.js` de Génération Liaison crée des sessions opaques hachées dans `app_sessions`. `server.js` authentifie ces sessions par Bearer. Aucun émetteur OpenID Connect, endpoint de découverte, JWKS, autorisation OIDC ou client fédéré n'est implémenté/configuré dans ces fichiers ou leurs manifestes.
2. **Émetteur et client non définis.** Il manque un issuer HTTPS réellement exploité, sa découverte vérifiable, un client enregistré pour l'entraide et sa méthode d'authentification. L'URL publique du site n'est pas automatiquement un issuer OIDC.
3. **Origines et redirections de production absentes de la configuration fournie.** L'entraide écoute localement par défaut ; ses exemples `ENTRAIDE_PUBLIC_ORIGIN` et `ENTRAIDE_ALLOWED_ORIGIN` sont vides. Des URL HTTPS exactes doivent être validées pour le service, le callback et les notifications de révocation. Aucune URL générique, wildcard, redirection fournie par le navigateur ou héritée des liens promotionnels ne peut remplacer cet enregistrement.
4. **Révocation source non raccordée à un protocole d'identité.** La fermeture, suspension, expiration, déconnexion et réinitialisation de mot de passe invalident les sessions locales du site. Aucun mécanisme standard ne répercute actuellement ces événements sur une session d'un autre service. Un ID token signé encore valide ne prouve pas qu'une session source reste active.
5. **Politique d'autorisation et d'exploitation à fixer.** L'autorité d'identité doit respecter les conditions de sécurité existantes de chaque rôle, en particulier le changement obligatoire des mots de passe provisoires, les suspensions et les vérifications applicables. La disponibilité et le comportement fail-closed de la revalidation/révocation doivent être décidés et vérifiés, pas supposés.

L'absence de configuration est constatée dans les fichiers fournis ; elle n'affirme pas qu'aucun fournisseur externe ne puisse exister ailleurs.

## Architecture à choisir avant implémentation

Utiliser **OpenID Connect avec Authorization Code + PKCE S256**, un fournisseur standard exploité et une bibliothèque cliente maintenue, par exemple [openid-client](https://github.com/panva/openid-client). Cette bibliothèque gère notamment découverte, Authorization Code, introspection et révocation ; elle **ne transforme pas** l'authentification personnalisée du site en fournisseur d'identité.

Il faut choisir explicitement soit un fournisseur standard relié à l'authentification source, soit un fournisseur standard hébergé sous contrôle de Génération Liaison. Aucun fournisseur commercial, hébergeur ou accord n'est choisi par cette documentation.

Conditions minimales du raccordement :

- Connexion du navigateur sur l'origine de l'autorité ; le mot de passe et le Bearer de session Génération Liaison ne quittent jamais cette application. Pas de signature maison, lien magique remplaçant OIDC, partage de base, iframe de connexion ou échange direct de sessions.
- Client et issuer HTTPS en allowlist ; endpoints issus de l'émetteur validé, callback exactement enregistré. Vérification des signatures/algorithmes, issuer, audience, expiration, `nonce` et liaison de la transaction au navigateur.
- `state`, `nonce` et vérificateur PKCE aléatoires conservés côté serveur, transaction courte et à usage unique. Cookie de transaction indépendant, HttpOnly/Secure et politique SameSite compatible avec le mode de réponse retenu. Traitement atomique des rejouements et protection CSRF du consentement.
- Pas de mot de passe, Bearer de session, access token ou ID token dans une URL. Un éventuel code d'autorisation standard ne doit pas être confondu avec un jeton de session ; le mode de réponse et les journaux doivent être validés pour éviter toute exposition.
- Sujet pairwise opaque, lié à l'issuer et à ce client ; aucun email obligatoire, aucun rapprochement par email et aucun identifiant de profil senior transmis. Scope minimal `openid`, sans carnet, profil médical, adresse, téléphone, groupes ou privilèges du site.
- Compte/session propres au service et rôle local non privilégié à la première connexion. Un administrateur Génération Liaison **ne devient pas** administrateur de l'entraide. Aucun chemin de fédération inverse ou pouvoir du service sur les sessions/comptes du site.
- Consentement explicite au raccordement, puis participation volontaire séparée et acceptation du donneur avant contact. L'autorité ne décide pas à la place de l'utilisateur.
- Propagation standard de la révocation, par exemple [OpenID Connect Back-Channel Logout](https://openid.net/specs/openid-connect-backchannel-1_0.html), liée aux événements de sessions source. Si l'exigence est de refuser chaque accès après révocation source, définir en plus une revalidation/introspection serveur et un refus en cas d'indisponibilité ; les notifications seules peuvent être retardées ou échouer. Ne pas annoncer de révocation immédiate sans démonstration.
- Aucune activation avant tests avec l'issuer réel ou son environnement de conformité et configuration approuvée des deux origines.

## Vérifications et limites des tests actuels

`test/federation-boundary.test.js` (à la racine) teste les applications existantes avec deux stockages isolés et des identifiants **fictifs** :

- Les cinq rôles source `senior`, `aidant`, `pro`, `establishment`, `staff`, avec et sans email, conservent leur propre authentification source. Cela **ne valide pas une connexion fédérée**.
- Pour chacun des cinq rôles, avec et sans email, les sessions source expirées, révoquées et les comptes désactivés restent refusés ; le changement obligatoire de mot de passe continue de bloquer les autres API.
- Les sessions fictives d'une application sont refusées par l'autre, même en cas d'email identique. Les identités, profils et privilèges source ne sont pas importés.
- Les routes de fédération absentes refusent les tentatives de callback, redirection et rejeu ; elles n'accordent ni session ni participation. Ces tests montrent un **refus par absence de fonction**, pas une implémentation de PKCE, CSRF ou OIDC.

Commande depuis la racine :

```powershell
node --test test\federation-boundary.test.js
```

L'intégration OIDC demandée pour les rôles, comptes sans email, consentements, PKCE/state/nonce, redirections, rejouements, révocation source et accès unidirectionnel **reste à implémenter et à tester après résolution des blocages**. Les tests actuels ne peuvent pas certifier un protocole non présent.

Les vérifications ont révélé un défaut source pour `pro` sans email : `addUserAccessFlags` appelait `toLowerCase()` sur `null`. Une garde de type est ajoutée à ce seul calcul de coordinateur dans `server.js`, sans changement des routes/liens administratifs. Aucun rôle supplémentaire n'est attribué ; sans email, le compte n'est pas coordinateur.

Résultats exécutés : **17 tests réussis** pour les frontières et les liens administratifs, puis **18 tests réussis** du service indépendant, dont les parcours Edge réels. Aucun échec ni test ignoré dans ces commandes. Le dépôt complet n'a pas été testé ; ces résultats ne constituent pas une validation OIDC.

Aucun déploiement, secret, bibliothèque installée ou modification des routes des administrations actuelles pour cette étape.
