const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'language.js'), 'utf8');

test('lost-person guidance keeps its safety limits in English', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  assert.equal(translate('Je suis perdu'), 'I am lost');
  assert.match(translate('Restez dans un endroit sûr et demandez de l’aide à une personne à proximité ou contactez un proche de confiance. En cas de danger immédiat, appelez les secours.'), /ask someone nearby for help.*call emergency services/);
  assert.match(translate('Aucun proche n’est prévenu automatiquement et aucune position n’est envoyée.'), /No one is notified automatically and no location is sent/);
});

test('senior home-address settings explain conditional professional sharing in English', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  assert.equal(translate('Mon adresse pour les rendez-vous'), 'My address for appointments');
  assert.equal(translate('Ville'), 'City');
  assert.equal(translate('Adresse du domicile'), 'Home address');
  assert.match(translate('Votre ville est indiquée au professionnel lors d’une demande. L’adresse complète n’apparaît dans ses demandes et son agenda qu’après confirmation du rendez-vous, si vous l’autorisez ci-dessous.'), /only after the appointment is confirmed/);
  assert.equal(translate('Autoriser l’affichage de mon adresse au professionnel après confirmation du rendez-vous'),
    'Allow the professional to see my address after the appointment is confirmed');
});

test('guardian dashboard labels translate to English', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  assert.equal(translate('Espace tuteur légal'), 'Legal guardian workspace');
  assert.equal(translate('Profils accompagnés'), 'Linked profiles');
  assert.equal(translate('Mes personnes accompagnées'), 'People I support');
  assert.equal(translate('Choisissez une personne pour voir ses informations.'), 'Choose a person to see their information.');
  assert.equal(translate('Ajouter la tâche pour'), 'Add the task for');
  assert.match(translate('La tâche sera visible par cette personne et ses aidants associés. Son ajout n’envoie pas de notification.'), /does not send a notification/);
  assert.match(translate('Changer de personne effacera la tâche non enregistrée. Continuer ?'), /erase the unsaved task/);
});

test('discovery browsing and conversation prompts translate to English', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  for (const [fr, en] of [
    ['Rechercher une recette', 'Search for a recipe'],
    ['Nom ou ingrédient', 'Name or ingredient'],
    ['Aucune recette trouvée.', 'No recipes found.'],
    ['1 recette trouvée.', '1 recipe found.'],
    ['{count} recettes trouvées.', '{count} recipes found.'],
    ['Voir une autre recette', 'See another recipe'],
    ['Voir une autre photo', 'See another photo'],
    ['Découvrir une autre musique', 'Discover another piece of music'],
    ['Quel plat aimez-vous partager avec vos proches ?', 'What dish do you like to share with your loved ones?'],
    ['Cette photo vous rappelle-t-elle un souvenir ?', 'Does this photo bring back a memory?'],
    ['Quelle musique vous rappelle un beau souvenir ?', 'What music brings back a happy memory?'],
    ['La découverte et cette question peuvent être ajoutées à un brouillon ; rien n’est envoyé automatiquement.',
      'The discovery and this question can be added to a draft; nothing is sent automatically.']
  ]) assert.equal(translate(fr), en);
});

test('iPhone installation steps explain the Safari shortcut in English', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  assert.equal(translate('Aide pour retrouver le site sur iPhone'), 'Help finding the website on iPhone');
  assert.equal(translate('Ouvrez Safari'), 'Open Safari');
  assert.equal(translate('Touchez Partager'), 'Tap Share');
  assert.equal(translate('Ajoutez le raccourci'), 'Add the shortcut');
  assert.equal(translate('1. Ouvrez Safari'), '1. Open Safari');
  assert.equal(translate('Sur votre iPhone, ouvrez Génération Liaison dans Safari.'), 'On your iPhone, open Génération Liaison in Safari.');
  assert.equal(translate('2. Touchez Partager'), '2. Tap Share');
  assert.equal(translate('Touchez le bouton Partager : le carré avec une flèche vers le haut.'), 'Tap the Share button: the square with an upward arrow.');
  assert.equal(translate('3. Ajoutez le raccourci'), '3. Add the shortcut');
  assert.equal(translate('Choisissez « Sur l’écran d’accueil » ou « Ajouter à l’écran d’accueil », puis touchez « Ajouter ». Faites défiler le menu si nécessaire.'),
    'Choose “Add to Home Screen”, then tap “Add”. Scroll through the menu if necessary.');
  assert.equal(translate('Si cette option n’apparaît pas, faites défiler le menu jusqu’en bas, touchez « Modifier les actions », puis ajoutez « Sur l’écran d’accueil ».'),
    'If this option does not appear, scroll to the bottom of the menu, tap “Edit Actions”, then add “Add to Home Screen”.');
});

test('coordination and Lia question templates translate to English', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  assert.equal(translate('Coordination des 7 prochains jours'), 'Coordination for the next 7 days');
  assert.equal(translate('À organiser (toutes dates)'), 'Needs arranging (all dates)');
  assert.equal(translate('Préparer sans envoyer'), 'Prepare without sending');
  assert.equal(translate('Organiser une activité'), 'Organize an activity');
  assert.match(translate('Le chat génératif de Lia est temporairement désactivé pour les comptes senior. Vous pouvez toujours lire vos rendez-vous, préparer une tâche ou contacter l’équipe.'),
    /temporarily unavailable for senior accounts/);
  assert.equal(translate('Réglages personnels de Lia (Premium)'), 'Personal Lia settings (Premium)');
  assert.equal(translate('Réponse indicative de votre assistant IA'), 'Indicative response from your AI assistant');
  assert.match(translate('Lia peut se tromper. Ce texte ne constitue pas un diagnostic ni un avis médical. Si vous avez une question de santé, vous pourriez demander l’avis d’un professionnel.'),
    /not a diagnosis or medical advice/);
  assert.equal(
    translate('Explique-moi simplement les étapes de cette démarche et indique-moi où vérifier les informations : '),
    'Simply explain the steps of this procedure and tell me where to check the information: '
  );
  assert.match(translate('Question préparée, non envoyée. Complétez-la et vérifiez-la avant l’envoi.'), /not sent/);
});

test('funeral wishes example retains its scope and privacy warning in English', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  assert.equal(translate('Mes volontés après mon décès'), 'My wishes after my death');
  assert.match(
    translate('Cette rubrique donne un exemple pour la France. Elle ne crée pas de testament ni de document juridique. L’application ne recueille, n’enregistre et ne transmet ici aucune volonté personnelle.'),
    /does not create a will or legal document.*does not collect, store or transmit/
  );
  assert.match(
    translate('Elle concerne uniquement les obsèques, pas la succession ni les directives médicales. Aucun proche n’est prévenu automatiquement : parlez de vos souhaits à une personne de confiance.'),
    /funeral wishes only.*No family member is notified automatically/
  );
});

test('sales and rental charts have English labels and states', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  assert.equal(translate('Ventes par mois'), 'Sales by month');
  assert.equal(translate('Locations par mois'), 'Rentals by month');
  assert.equal(translate('Chargement des diagrammes…'), 'Loading charts…');
  assert.equal(translate('Impossible de charger les diagrammes.'), 'Unable to load charts.');
  assert.equal(translate('Aucun dossier conservé pour ce diagramme.'), 'No retained records for this chart.');
  assert.match(translate('Diagrammes par mois de date confirmée : dossiers conservés non annulés, y compris les locations terminées. Les dossiers supprimés avec un compte et les mois sans dossier ne sont pas affichés.'), /completed rentals.*deleted with an account/);
});

test('administrator resource capacity labels explain unknown hosting quotas', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  assert.equal(translate('Ressources du serveur'), 'Server resources');
  assert.equal(translate('Actualiser les ressources'), 'Refresh resources');
  assert.equal(
    translate('Instantané de la mémoire, des tables du schéma PostgreSQL courant et de la taille totale de la base ; ce n’est pas une prévision de croissance. Les catégories photo et justificatifs comptent les tables entières, index compris, pas seulement les fichiers. Le quota PostgreSQL n’est pas détecté automatiquement : renseignez DATABASE_STORAGE_LIMIT_BYTES avec la limite vérifiée du forfait pour calculer l’espace restant.'),
    'Snapshot of memory, tables in the current PostgreSQL schema, and total database size; it is not a growth forecast. Photo and verification-document categories count whole tables, including indexes, not just files. The PostgreSQL quota is not detected automatically; set DATABASE_STORAGE_LIMIT_BYTES to the verified plan limit to calculate remaining capacity.'
  );
  assert.equal(
    translate('Base PostgreSQL : taille actuelle {used} ; quota et espace restant inconnus.'),
    'PostgreSQL database: current size {used}; quota and remaining capacity are unknown.'
  );
  assert.equal(
    translate('Tables applicatives du schéma courant, index inclus : {used}, soit {percent} de la base PostgreSQL.'),
    'Application tables in the current schema, indexes included: {used}, {percent} of the PostgreSQL database.'
  );
  assert.equal(translate('Part des tables applicatives dans PostgreSQL'), 'Application tables as a share of PostgreSQL');
  assert.equal(translate('Tables applicatives'), 'Application tables');
  assert.equal(translate('Répartition des tables applicatives'), 'Application table breakdown');
  assert.equal(translate('Profils, photos et justificatifs'), 'Profiles, photos and verification documents');
  assert.equal(translate('Autres tables applicatives'), 'Other application tables');
  assert.equal(translate('Détail Lia — conversations et profils : {used}.'), 'Lia breakdown — conversations and profiles: {used}.');
  assert.equal(translate('Détail Lia — journal vocal : {used}.'), 'Lia breakdown — voice journal: {used}.');
  assert.equal(translate('Détail Lia — bien-être et sécurité : {used}.'), 'Lia breakdown — wellbeing and safety: {used}.');
  assert.equal(translate('Détail Lia — profils, photos et justificatifs : {used}.'), 'Lia breakdown — profiles, photos and verification documents: {used}.');
  assert.equal(translate('Détail Lia — autres tables applicatives : {used}.'), 'Lia breakdown — other application tables: {used}.');
  assert.equal(
    translate('Conteneur : mémoire utilisée {used} / {limit} ({percent} du plafond) ; restante {available}.'),
    'Container: memory used {used} / {limit} ({percent} of limit); available {available}.'
  );
  assert.equal(
    translate('Base PostgreSQL : taille {used} / {limit} ({percent} du quota configuré) ; espace restant {available}.'),
    'PostgreSQL database: size {used} / {limit} ({percent} of configured quota); remaining space {available}.'
  );
  assert.equal(
    translate('Limite mémoire du conteneur non exposée par l’hébergement ; mémoire disponible inconnue.'),
    'Container memory limit is not exposed by the host; available memory is unknown.'
  );
  assert.equal(
    translate('Impossible de mesurer les ressources du serveur.'),
    'Unable to measure server resources.'
  );
});

test('notification count refresh failures are translated', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  assert.equal(translate('Impossible d’actualiser le compteur de notifications.'), 'Unable to refresh the notification count.');
  assert.equal(translate('Réponse enregistrée, mais impossible d’actualiser les données.'), 'Response saved, but data could not be refreshed.');
  assert.equal(translate('Cette invitation a déjà été traitée. Actualisez les notifications.'), 'This invitation has already been handled. Refresh notifications.');
  assert.equal(translate('Cette invitation n’est plus à jour. Actualisez les notifications.'), 'This invitation is no longer up to date. Refresh notifications.');
  assert.equal(translate('Le statut attendu de l’invitation est invalide.'), 'The expected invitation status is invalid.');
});

test('example account workspace content has English translations', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  assert.equal(translate('Comptes exemples'), 'Example accounts');
  assert.equal(translate('Voir les comptes exemples'), 'View example accounts');
  assert.equal(
    translate('Ces profils sont entièrement fictifs et disponibles en lecture seule. Aucune action ne crée de compte, ne modifie votre compte ni n’accède à des données réelles.'),
    'These profiles are entirely fictional and read-only. No action creates an account, changes your account or accesses real data.'
  );
  assert.equal(
    translate('Le profil senior de Jeanne est présenté comme exemple. Dans l’application réelle, un aidant accède au profil uniquement après autorisation.'),
    'Jeanne’s senior profile is shown as an example. In the real app, a caregiver can access a profile only after authorization.'
  );
  assert.equal(translate('Prochain rendez-vous'), 'Next appointment');
  assert.equal(translate('Visite du jour'), 'Today’s visit');
  assert.equal(translate('Note du quotidien'), 'Daily update');
});

test('professional workspace descriptions translate to English', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  for (const [french, english] of [
    ['Accueil et informations du jour', 'Home and daily information'],
    ['La synthèse rassemble les rendez-vous, demandes, services, tâches et messages accessibles à votre compte. Elle ne constitue pas un dossier médical.',
      'The summary brings together the appointments, requests, services, tasks and messages available to your account. It is not a medical record.'],
    ['Listes de courses partagées', 'Shared shopping lists'],
    ['Elles apparaissent uniquement pour les seniors qui vous ont autorisé à les consulter. Vos modifications sont synchronisées avec les autres personnes autorisées.',
      'These lists appear only for older adults who have authorized you to view them. Your changes are synchronized with the other authorized people.'],
    ['Annuaire intérieur et extérieur', 'Internal and external directory'],
    ['Recherchez des professionnels par nom, activité, service, ville, code postal, rayon ou jour disponible. Les dossiers vérifiés sont affichés en priorité, mais cette vérification ne certifie ni les qualifications, ni les assurances, ni la qualité des prestations. L’annuaire partagé contient les professionnels enregistrés par le senior et reste visible et modifiable par lui et ses aidants associés. Une recherche par ville ou code postal transmet ces données à geo.api.gouv.fr pour trouver le centre de la commune; le rayon est calculé à vol d’oiseau. La position GPS, si vous l’utilisez, ne sert qu’à cette recherche et n’est pas enregistrée.',
      'Search for professionals by name, activity, service, city, postal code, radius or available day. Verified profiles appear first, but verification does not certify qualifications, insurance or service quality. The shared directory contains professionals saved by the older adult and remains visible and editable to them and their associated caregivers. A city or postal-code search sends that information to geo.api.gouv.fr to find the town center; the radius is calculated in a straight line. If you use GPS, it is only used for this search and is not saved.'],
    ['Demandes et propositions de rendez-vous', 'Appointment requests and proposals'],
    ['Consultez les demandes et répondez selon vos disponibilités. Une proposition réserve temporairement le créneau pendant 15 minutes et doit être acceptée avant son expiration. Avant confirmation, vous voyez le nom et la ville; l’adresse complète du senior apparaît uniquement après confirmation et si son consentement au partage est toujours actif.',
      'Review requests and respond according to your availability. A proposal temporarily reserves the time slot for 15 minutes and must be accepted before it expires. Before confirmation, you see the person’s name and city; the older adult’s full address appears only after confirmation and while their sharing consent remains active.'],
    ['Agenda et planning des visites', 'Calendar and visit schedule'],
    ['Consultez les rendez-vous autorisés, les visites prévues et les demandes en attente, qui restent distinctes des rendez-vous confirmés. Les horaires sont indiqués à l’heure de Paris. Les descriptions de vos événements personnels restent privées dans votre agenda.',
      'Review authorized appointments, planned visits and pending requests, which remain separate from confirmed appointments. Times are shown in Paris time. Descriptions of your personal events remain private in your calendar.'],
    ['Mes tâches confiées', 'Tasks assigned to me'],
    ['Consultez les tâches qui vous sont attribuées et indiquez lorsqu’elles sont terminées. Une attribution ne vaut ni acceptation de la prestation ni confirmation d’un rendez-vous.',
      'Review tasks assigned to you and mark them when complete. An assignment is not acceptance of the service or confirmation of an appointment.'],
    ['Arrivée par QR', 'QR check-in'],
    ['Scannez le code présenté par le senior, ou saisissez-le, pour valider l’arrivée d’une visite acceptée qui vous est attribuée et pendant la période prévue. Le code ne révèle ni le nom ni le profil du senior.',
      'Scan the code shown by the older adult, or enter it, to check in for an accepted visit assigned to you during the allowed time window. The code does not reveal the older adult’s name or profile.'],
    ['Journal du quotidien', 'Daily journal'],
    ['Retrouvez les étapes de visite et les notes pratiques, accessibles aux personnes autorisées. Ce journal ne remplace pas un dossier médical : n’y saisissez aucune donnée clinique ni information d’urgence.',
      'Find visit steps and practical notes that are available to authorized people. This journal is not a medical record: do not enter clinical or emergency information.'],
    ['Agenda des services du quotidien', 'Everyday services schedule'],
    ['Il affiche uniquement vos rendez-vous de services, comme les repas, la coiffure ou le ménage, avec les coordonnées utiles à leur réalisation. Aucun dossier ni renseignement médical n’y est accessible.',
      'It displays only your service appointments, such as meal delivery, hairdressing or housekeeping, with the contact details needed to carry them out. No medical record or health information is available here.'],
    ['Contacts, messages et appels vidéo', 'Contacts, messages and video calls'],
    ['Ajoutez un contact inscrit pour échanger par message; chacun doit ajouter l’autre, sauf si vous êtes déjà associés comme senior et aidant. La visio se fait à deux : votre contact doit rejoindre l’invitation dans les cinq minutes et l’appel se termine au plus tard après une heure. Ces moyens de communication ne remplacent pas les secours.',
      'Add an account holder as a contact to exchange messages; each person must add the other unless you are already linked as an older adult and caregiver. Video calls are one-to-one: your contact must join within five minutes, and calls end after one hour at the latest. These communication tools do not replace emergency services.'],
    ['Réglages et notifications', 'Settings and notifications'],
    ['Gérez votre compte, la langue, l’affichage et les canaux de notification disponibles. Les alertes par e-mail, SMS ou appareil sont facultatives et leur réception n’est pas garantie; consultez aussi votre espace dans l’application.',
      'Manage your account, language, display and available notification channels. Email, text-message and device alerts are optional and delivery is not guaranteed; also check your workspace in the app.'],
    ['Vérification du compte professionnel', 'Professional account verification'],
    ['L’accès à l’espace intervenant est ouvert après vérification manuelle du dossier, notamment de la pièce d’identité et du Kbis. Cette vérification ne certifie pas les compétences, les assurances ni la qualité des prestations.',
      'Access to the professional workspace opens after a manual review of the file, including identity and business-registration documents. This review does not certify qualifications, insurance or service quality.'],
    ['Liens complémentaires', 'Additional links'],
    ['L’agenda des sorties s’ouvre sur un service séparé; vérifiez les informations auprès de l’organisateur. Le carnet de santé accessible dans cette démo est fictif et ne constitue pas un dossier médical réel.',
      'The outings calendar opens a separate service; verify information with the organizer. The health journal available in this demo is fictional and is not a real medical record.']
  ]) assert.equal(translate(french), english, french);
});

test('message and appointment read-aloud controls translate and explain the audible output', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  assert.equal(translate('🔊 Écouter'), '🔊 Listen');
  assert.equal(translate('Écouter le message'), 'Listen to the message');
  assert.equal(translate('Écouter le rendez-vous'), 'Listen to the appointment');
  assert.equal(translate('Arrêtez la dictée avant de lancer la lecture.'), 'Stop dictation before starting playback.');
  assert.equal(translate('Attendez la fin de la confirmation vocale d’urgence avant de lancer la lecture.'),
    'Wait until emergency voice confirmation ends before starting playback.');
  assert.equal(translate('Arrêt du micro en cours. Vous pouvez confirmer avec le bouton.'),
    'The microphone is stopping. You can confirm using the button.');
  assert.equal(translate('L’arrêt du micro n’a pas été confirmé. Désactivez-le dans votre navigateur. Vous pouvez confirmer avec le bouton.'),
    'The microphone has not confirmed it stopped. Disable it in your browser. You can confirm using the button.');
  assert.equal(translate('Le micro est arrêté. Vous pouvez réessayer ou confirmer avec le bouton.'),
    'The microphone has stopped. You can try again or confirm using the button.');
  assert.equal(
    translate('La lecture démarre uniquement lorsque vous appuyez sur « Écouter ». Les personnes à proximité peuvent entendre le contenu.'),
    'Playback starts only when you tap “Listen”. People nearby may hear the content.'
  );
});

test('Lia voice selection and its privacy notice translate to English', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  assert.equal(translate('Voix de Lia'), 'Lia voice');
  assert.equal(translate('Voix par défaut de l’appareil'), 'Default device voice');
  assert.equal(translate('Écouter la voix choisie'), 'Listen to the selected voice');
  assert.equal(translate('Les voix de la langue de l’application sont affichées en premier.'),
    'Voices in the app’s language are shown first.');
  assert.equal(translate('Selon la voix et l’appareil, son fournisseur peut traiter le texte lu.'),
    'Depending on the voice and device, its provider may process the text read aloud.');
  assert.equal(translate('La voix enregistrée est indisponible. La voix par défaut sera utilisée en attendant.'),
    'The saved voice is unavailable. The default voice will be used until it returns.');
  assert.equal(translate('Lecture de la voix d’essai en cours…'), 'Playing the sample voice…');
  assert.equal(translate('L’essai de la voix est terminé.'), 'The voice sample has finished.');
  assert.equal(translate('Attendez l’arrêt du microphone avant de tester la voix. Si l’arrêt n’est pas confirmé, désactivez le micro dans le navigateur et rechargez la page.'),
    'Wait for the microphone to stop before testing the voice. If it does not confirm it has stopped, disable the microphone in the browser and reload the page.');
  assert.equal(translate('Le microphone est arrêté. Vous pouvez tester la voix.'),
    'The microphone has stopped. You can test the voice.');
});

test('sharing earlier Lia context is optional and its confirmation is explicit', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  assert.equal(translate('Options de partage facultatives'), 'Optional sharing settings');
  assert.equal(translate('Lia peut se tromper : vérifiez ses réponses.'), 'Lia can make mistakes: check its answers.');
  assert.equal(translate('La personne doit accepter votre demande. Si elle n’a pas encore de compte, réessayez après son inscription.'),
    'The person must accept your request. If they do not have an account yet, try again after they register.');
  assert.equal(translate('Joindre jusqu’aux deux derniers messages de la conversation'),
    'Include up to the last two messages from the conversation');
  assert.match(
    translate('Facultatif : sans cette option, Lia ne reçoit que votre demande actuelle. Si vous la cochez, les messages précédents disponibles (jusqu’à deux) sont envoyés à OpenAI avec votre demande, après confirmation. Vérifiez qu’ils ne contiennent pas de données de santé ou sensibles. Un « oui » peut alors répondre à la question précédente de Lia.'),
    /without this option.*only your current request.*up to the last two available messages.*after confirmation.*health or sensitive data/i
  );
  assert.equal(
    translate('Envoyer votre demande et jusqu’aux deux derniers messages de la conversation à OpenAI ?'),
    'Send your request and up to the last two messages from the conversation to OpenAI?'
  );
  assert.equal(
    translate('Aucun échange récent de Lia n’est disponible. Décochez l’option ou envoyez votre question sans contexte précédent.'),
    'No recent Lia exchange is available. Uncheck the option or send your question without previous context.'
  );
});

test('daily reassurance explains that selecting a mood does not notify caregivers', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  assert.equal(translate('Tout va bien aujourd’hui'), 'Everything is fine today');
  assert.equal(
    translate('Choisir une humeur ne prévient personne. Pour partager votre réponse, choisissez vos aidants et confirmez dans le formulaire.'),
    'Choosing a mood does not notify anyone. To share your answer, select your caregivers and confirm in the form.'
  );
});

test('professional voice dictation warns against sensitive information in English', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  assert.equal(
    translate('Ne dictez pas de données de santé ou d’informations sensibles.'),
    'Do not dictate health data or sensitive information.'
  );
});

test('task dictation explains privacy and review in English', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  assert.equal(translate('🎙️ Dicter la tâche'), '🎙️ Dictate the task');
  assert.match(translate('La dictée dépend du navigateur : son fournisseur peut traiter votre voix. Vérifiez le titre avant d’ajouter la tâche. Évitez les informations médicales ou sensibles.'), /provider may process your voice.*Avoid medical or sensitive information/);
  assert.match(translate('Dictée ajoutée. Vérifiez le titre avant d’ajouter la tâche.'), /Check the title/);
  assert.equal(translate('La note a atteint 1 200 caractères. Vérifiez le texte.'), 'The note has reached 1,200 characters. Check the text.');
  assert.equal(translate('La note est pleine. Effacez du texte avant de reprendre la dictée.'), 'The note is full. Delete some text before resuming dictation.');
  assert.equal(translate('Caractères utilisés : {count} / {max}'), 'Characters used: {count} / {max}');
  assert.equal(translate('Arrêtez la dictée avant d’effacer la note.'), 'Stop dictation before clearing the note.');
  assert.equal(translate('Arrêtez la dictée avant de demander une proposition.'), 'Stop dictation before requesting a suggestion.');
  assert.equal(translate('Arrêtez la dictée avant d’ajouter la tâche.'), 'Stop dictation before adding the task.');
  assert.equal(translate('Arrêtez la dictée en cours avant d’en démarrer une autre.'), 'Stop the current dictation before starting another.');
  assert.equal(translate('Effacer toute cette note ? Cette action est irréversible.'), 'Clear this entire note? This cannot be undone.');
  assert.equal(translate('La note est déjà vide.'), 'The note is already empty.');
  assert.equal(translate('Note effacée.'), 'Note cleared.');
  assert.equal(translate('Tâche ajoutée. Vos modifications restent à ajouter.'), 'Task added. Your changes have not been added yet.');
  assert.match(translate('Après votre confirmation, la note si elle est renseignée, sinon le titre, et la date du jour à Paris sont envoyés à OpenAI pour proposer un titre et éventuellement une date. L’IA peut se tromper. Ne transmettez aucune donnée de santé ou information sensible.'), /sent to OpenAI.*Do not send health data/);
  assert.match(translate('Si vous demandez une proposition de tâche et confirmez, seule la note saisie (ou, si elle est vide, le titre) et la date du jour à Paris sont transmis à OpenAI avec le paramètre de non-stockage de l’API. Vérifiez le titre et la date proposés : aucune tâche n’est créée sans votre action.'), /no task is created without your action/);
  assert.match(translate('Le texte envoyé est transmis à OpenAI pour produire un signal indicatif de sécurité. L’application affiche un message fixe, et non une réponse générée librement par l’IA. Votre réponse et le message affiché sont conservés dans l’application pendant 30 jours maximum. Le partage avec les aidants est facultatif et se confirme séparément.'), /sent to OpenAI.*indicative safety signal.*fixed message.*kept in the application for up to 30 days.*confirmed separately/);
  assert.match(translate('Votre réponse a peut-être été enregistrée. Rechargez la page pour vérifier avant de réessayer ; le texte encore saisi pourrait être effacé. En cas de danger immédiat, contactez les secours locaux.'), /may have been saved.*Reload the page.*text.*may be lost.*local emergency services/);
  assert.match(translate('Est-ce que tout va bien ? Avez-vous besoin d’aide ? Aucun appel ne sera passé automatiquement. Si vous ne répondez pas sous 60 secondes pendant que l’application est ouverte, l’application essaiera de prévenir vos aidants actifs. La notification peut échouer.'), /try to notify.*notification may fail/);
  assert.match(translate('Votre réponse ou l’alerte n’a pas pu être confirmée. Aucun appel n’est passé automatiquement. En cas de danger immédiat, contactez les secours locaux ou demandez à une personne proche de le faire. Vérifiez la situation avant de réessayer.'), /alert could not be confirmed.*No call.*local emergency services/);
  assert.match(translate('Cette fonction n’est pas un service d’urgence. L’IA peut se tromper ou ne pas repérer une situation urgente et ne surveille pas votre sécurité. En cas de danger immédiat en France, appelez le 112 ou le 15. Dans un autre pays, contactez les secours locaux.'), /AI may be wrong or fail to notice an urgent situation.*does not monitor your safety/);
});

function setup(initialLanguage = 'fr', texts = ['Date de naissance', 'Chargement des messages…']) {
  const listeners = new Map();
  const nodes = texts.map(textContent => ({
    textContent, parentElement: { closest: () => false }
  }));
  const attributes = new Map([['aria-label', 'Adresse e-mail']]);
  const field = {
    hasAttribute: name => attributes.has(name),
    getAttribute: name => attributes.get(name) ?? null,
    setAttribute: (name, value) => attributes.set(name, value)
  };
  const makeElement = () => ({
    setAttribute() {}, addEventListener() {}, append() {}
  });
  const window = {
    localStorage: { getItem: () => initialLanguage, setItem() {} },
    addEventListener(name, callback) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(callback);
    },
    dispatchEvent(event) {
      for (const callback of listeners.get(event.type) || []) callback(event);
    }
  };
  let ready;
  const document = {
    title: 'Génération Liaison : carnet de liaison pour tous',
    documentElement: {},
    body: { insertBefore() {}, querySelectorAll: () => [field] },
    head: { append() {} },
    createElement: makeElement,
    querySelectorAll: () => [],
    addEventListener(name, callback) { if (name === 'DOMContentLoaded') ready = callback; },
    createTreeWalker() {
      let index = 0;
      return {
        nextNode() { if (index >= nodes.length) return false; this.currentNode = nodes[index++]; return true; }
      };
    }
  };
  vm.runInNewContext(source, {
    window, document, NodeFilter: { SHOW_TEXT: 4 },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    console
  });
  ready();
  return { window, document, nodes, attributes };
}

test('skip link translates and returns to French when the language changes', () => {
  const app = setup('en', ['Aller au contenu principal']);
  assert.equal(app.nodes[0].textContent, 'Skip to main content');
  app.window.generationLiaisonSetLanguage('fr');
  assert.equal(app.nodes[0].textContent, 'Aller au contenu principal');
  app.window.generationLiaisonSetLanguage('en');
  assert.equal(app.nodes[0].textContent, 'Skip to main content');
});

test('static text and labels translate and return to French', () => {
  const app = setup('en');
  assert.equal(app.nodes[0].textContent, 'Date of birth');
  assert.equal(app.attributes.get('aria-label'), 'Email address');
  app.window.generationLiaisonSetLanguage('fr');
  assert.equal(app.nodes[0].textContent, 'Date de naissance');
  assert.equal(app.attributes.get('aria-label'), 'Adresse e-mail');
  app.window.generationLiaisonSetLanguage('en');
  assert.equal(app.nodes[0].textContent, 'Date of birth');
  assert.equal(app.document.documentElement.lang, 'en');
  assert.equal(app.window.generationLiaisonTranslate('Messages avec mes contacts'), 'Messages with my contacts');
  assert.equal(app.window.generationLiaisonTranslate('Choisir un correspondant'), 'Choose a contact');
  assert.equal(app.window.generationLiaisonTranslate('Choisissez votre mot de passe personnel'), 'Choose your personal password');
  for (const [french, english] of [
    ['Ouvrir la conversation', 'Open conversation'],
    ['Voir le message automatique', 'View automatic message'],
    ['Choisissez un résident, puis affichez son carnet.', 'Choose a resident, then open their journal.'],
    ['Les messages affichés sont marqués comme lus à l’ouverture. Le filtre non lu charge jusqu’à 100 messages à la fois.', 'Displayed messages are marked as read when opened. The unread filter loads up to 100 messages at a time.'],
    ['Afficher uniquement les messages non lus', 'Show unread messages only'],
    ['Afficher toutes les conversations', 'Show all conversations'],
    ['Une conversation contient des messages non lus.', '1 conversation has unread messages.'],
    ['{count} conversations contiennent des messages non lus.', '{count} conversations have unread messages.'],
    ['Aucun message non lu dans les conversations récentes.', 'No unread messages in recent conversations.'],
    ['Aucun message non lu parmi les 20 conversations affichées. Des échanges plus anciens sont peut-être disponibles dans Messages.', 'No unread messages among the 20 conversations shown. Older conversations may be available in Messages.'],
    ['Suivi des ventes et locations', 'Sales and rental tracking'],
    ['Nombre de dossiers confirmés et conservés, ventilé entre ventes et locations.', 'Count of retained confirmed records, split between sales and rentals.'],
    ['Total des dossiers', 'Total records'],
    ['Répartition des dossiers', 'Record breakdown'],
    ['Dossiers de vente', 'Sales records'],
    ['Dossiers de location', 'Rental records'],
    ['Location envisagée', 'Rental considered'],
    ['Aucun contact pour le moment.', 'No key contacts at the moment.'],
    ['Aucun correspondant disponible dans votre messagerie.', 'No contacts are available for messaging.'],
    ['Aucun compte soignant.', 'No care staff accounts.'],
    ['Ce compteur compte les enregistrements, pas les quantités de tablettes, les montants, les factures ou les encaissements. La facturation et les paiements en ligne ne sont pas activés.', 'This counter counts records, not tablet quantities, amounts, invoices or payments received. Invoicing and online payments are not enabled.'],
    ['Objectifs comptables envisagés', 'Proposed accounting goals'],
    ['Ces idées ne correspondent pas à des fonctions disponibles dans l’application.', 'These proposals are not features currently available in the application.'],
    ['Des solutions numériques pour simplifier votre comptabilité et optimiser votre trésorerie.', 'Digital solutions to simplify your accounting and optimize your cash flow.'],
    ['Automatisez vos processus comptables pour gagner en productivité.', 'Automate your accounting processes to improve productivity.'],
    ['Outils performants pour une gestion simplifiée et un pilotage précis de votre entreprise.', 'Effective tools for simpler management and precise business oversight.'],
    ['Quantité de tablettes vendues', 'Quantity of tablets sold'],
    ['Historique agrégé, tous pays. La quantité mensuelle correspond aux ventes confirmées de tablettes, pas à un chiffre d’affaires. Les locations en cours restent un état actuel, pas un événement mensuel. Les anciennes données effacées ne peuvent pas être reconstituées.', 'Aggregate history across all countries. The monthly quantity is confirmed tablet units sold, not revenue. Ongoing rentals remain a current state, not a monthly event. Previously erased data cannot be reconstructed.'],
    ['Connexion Sécurisée', 'Secure sign-in'],
    ['Créer un Compte', 'Create an account'],
    ['Votre profil', 'Your profile']
  ]) assert.equal(app.window.generationLiaisonTranslate(french), english);
  assert.equal(app.window.generationLiaisonTranslate('Pour activer un compte créé par l’administration, j’accepte les'), 'To activate an account created by the administration, I accept the');
  assert.equal(app.window.generationLiaisonTranslate(' et la '), ' and the ');
  assert.equal(app.window.generationLiaisonTranslate('Les versions françaises des conditions et de la politique de confidentialité restent disponibles ; leurs traductions anglaises sont provisoires.'), 'The French versions of the terms and privacy policy remain available; their English translations are provisional.');
  assert.match(app.window.generationLiaisonTranslate('Le Kbis est un justificatif français. Pour une activité à l’étranger, contactez l’équipe avant l’inscription.'), /contact the team before registering/);
  assert.match(app.window.generationLiaisonTranslate('Dites : « Je confirme l’appel d’urgence ». Aucun composeur ne sera ouvert si la phrase n’est pas reconnue.'), /Say in French/);
  assert.match(app.window.generationLiaisonTranslate('Vous avez indiqué avoir besoin d’aide. En France, choisissez le 112 ou, en cas d’incendie, le 18. Dans un autre pays, contactez les secours locaux. Une seconde confirmation sera demandée avant l’alerte aux aidants et l’ouverture du composeur.'), /In another country, contact local emergency services/);
  assert.equal(app.window.generationLiaisonTranslate('Vos rendez-vous autorisés, heure de Paris'), 'Your authorized appointments, Paris time');
  assert.equal(
    app.window.generationLiaisonTranslate('En France, utilisez ces numéros. Dans un autre pays, contactez les secours locaux.'),
    'Use these numbers in France. In another country, contact local emergency services.'
  );
  assert.equal(app.window.generationLiaisonTranslate('Autre numéro de secours local'), 'Other local emergency number');
  assert.match(
    app.window.generationLiaisonTranslate('Saisissez le numéro de secours que vous connaissez pour l’endroit où vous êtes. L’application ne détermine pas votre position ni le numéro local. Cet appel ne prévient pas vos aidants : vous devrez lancer l’appel sur votre téléphone.'),
    /does not determine your location or the local number.*does not notify your caregivers/
  );
  assert.match(
    app.window.generationLiaisonTranslate('Pour confirmer par la voix, dites : « Je confirme l’appel d’urgence ». La confirmation vocale dépend du navigateur et peut être traitée par son fournisseur ; Génération Liaison ne conserve pas l’audio. Le bouton de confirmation reste disponible.'),
    /say in French: “Je confirme l’appel d’urgence”/
  );
});

test('profile, journal and sudoku labels translate in both directions', () => {
  const app = setup('en', ['Texte']);
  assert.equal(app.nodes[0].textContent, 'Text');
  assert.equal(app.window.generationLiaisonTranslate('Ajouter ou modifier ma photo de profil'), 'Add or change my profile photo');
  assert.equal(app.window.generationLiaisonTranslate('Grille de sudoku'), 'Sudoku grid');
  assert.equal(app.window.generationLiaisonTranslate('Grille de sudoku 9 × 9'), '9 × 9 sudoku grid');
  assert.equal(app.window.generationLiaisonTranslate('Pain\nLait\nPommes'), 'Bread\nMilk\nApples');
  app.window.generationLiaisonSetLanguage('fr');
  assert.equal(app.nodes[0].textContent, 'Texte');
  assert.equal(app.window.generationLiaisonTranslate('Grille de sudoku'), 'Grille de sudoku');
});

test('homepage, administration and game labels translate without overwriting changed titles', () => {
  const app = setup('en', [
    'Contactez l’équipe à ',
    '. Pour en savoir plus sur vos données, consultez la ',
    'Un espace pour la direction'
  ]);
  assert.equal(app.document.title, 'Génération Liaison: a shared journal for everyone');
  assert.deepEqual(app.nodes.map(node => node.textContent), [
    'Contact the team at ', '. To learn more about your data, see the ', 'A workspace for management'
  ]);
  for (const [french, english] of [
    ['Rubriques de l’administration', 'Administration sections'],
    ['Une personne âgée entourée de ses proches.', 'An older person surrounded by family.'],
    ['Ligne 3, colonne 2 : vide', 'Row 3, column 2: empty'],
    ['Carte 8 : cachée', 'Card 8: hidden']
  ]) assert.equal(app.window.generationLiaisonTranslate(french), english);
  app.document.title = 'Titre modifié par la page';
  app.window.generationLiaisonSetLanguage('fr');
  assert.equal(app.document.title, 'Titre modifié par la page');
  assert.equal(app.nodes[2].textContent, 'Un espace pour la direction');
});

test('Lia simulation renders its dynamic stages and decision in the selected language', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'simulation-louis-autonome.html'), 'utf8');
  assert.match(page, /<script src="\/language\.js"><\/script>/);
  const start = page.lastIndexOf('<script>');
  const end = page.indexOf('</script>', start);
  assert.ok(start >= 0 && end > start);
  const app = setup('en', ['Lia progresse avec vous', 'Simulation fictive :', 'Le parcours proposé']);
  assert.deepEqual(app.nodes.map(node => node.textContent), [
    'Lia grows with you', 'Fictional simulation:', 'The proposed process'
  ]);
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      id, textContent: '', disabled: false, hidden: false, value: id === 'mission' ? 'accessibilite' : '',
      children: [], events: {},
      classList: { toggle() {} },
      replaceChildren(...children) { this.children = children; },
    append(...children) { this.children.push(...children); },
      addEventListener(type, handler) { this.events[type] = handler; }
    });
    return elements.get(id);
  };
  const document = { getElementById: element, createElement: tag => element(tag) };
  vm.runInNewContext(page.slice(start + '<script>'.length, end), { window: app.window, document });
  const result = element('result');
  const next = element('next');
  assert.equal(result.children[0].textContent, 'Ready to begin');
  assert.equal(element('next').textContent, 'Start');
  next.events.click();
  assert.equal(result.children[0].textContent, '1. A task is assigned to Lia');
  assert.equal(result.children[1].textContent, 'Find an idea to make the senior home screen buttons easier to identify.');
  next.events.click();
  assert.match(result.children[1].textContent, /Lia imagines pairing each label with a clear icon/);
  next.events.click();
  next.events.click();
  element('approve').events.click();
  assert.equal(result.children[0].textContent, 'Proposal accepted in the simulation');
  assert.equal(element('journal').textContent,
    'Example note to review: Idea to verify: pair the text with an icon without replacing it. No real note was created.');
  app.window.generationLiaisonSetLanguage('fr');
  assert.equal(result.children[0].textContent, 'Proposition acceptée dans la simulation');
  assert.match(element('journal').textContent, /Idée à vérifier/);
  element('next-cycle').events.click();
  assert.equal(result.children[0].textContent, 'La suite possible');
  app.window.generationLiaisonSetLanguage('en');
  assert.equal(result.children[0].textContent, 'What could happen next');
  assert.match(result.children[1].textContent, /Lia could prepare a mockup/);
});

test('account closure queue labels, filters and actions translate to English', () => {
  const app = setup('en');
  for (const [french, english] of [
    ['Demandes de clôture et d’effacement', 'Account closure and deletion requests'],
    ['Le compte est désactivé dès la demande. Traitez chaque demande dans les 30 jours calendaires suivant sa réception. L’IA prépare un pré-jugement indicatif à partir d’un inventaire minimisé ; elle n’accède ni au contenu des notes et transmissions ni aux justificatifs professionnels. L’administration vérifie les données réelles, décide des suppressions ou conservations, puis confirme le traitement avec une note.',
      'The account is disabled as soon as the request is made. Handle each request within 30 calendar days of receipt. The AI prepares an indicative preliminary assessment from a minimized inventory; it cannot access the content of notes or updates, or professional documents. The administration checks the actual data, decides what to delete or retain, then confirms processing with a note.'],
    ['Demande reçue', 'Request received'],
    ['Échéance (30 jours)', 'Due date (30 days)'],
    ['Compte', 'Account'],
    ['Rôle', 'Role'],
    ['État', 'State'],
    ['Actions', 'Actions'],
    ['Pré-jugement Lia et inventaire', 'Lia preliminary assessment and inventory'],
    ['Rechercher un nom ou un e-mail', 'Search by name or email'],
    ['Filtrer par état', 'Filter by status'],
    ['Toutes les demandes', 'All requests'],
    ['À examiner', 'Needs review'],
    ['En cours de traitement', 'In progress'],
    ['Filtrer les échéances', 'Filter deadlines'],
    ['Délais dépassés', 'Overdue deadlines'],
    ['Échéance dans les 7 prochains jours', 'Due within the next 7 days'],
    ['Échéances plus tard', 'Later deadlines'],
    ['Échéances inconnues', 'Unknown deadlines'],
    ['Demandes affichées', 'Requests shown'],
    ['Dossier apparemment simple à examiner', 'Apparently straightforward to review'],
    ['Données partagées à examiner', 'Shared data to review'],
    ['Vérifications supplémentaires recommandées', 'Additional checks recommended'],
    ['Justificatifs professionnels', 'Professional verification documents'],
    ['Notifications', 'Notifications'],
    ['Envois de notifications', 'Notification deliveries'],
    ['Messages entre contacts', 'Messages between contacts'],
    ['Abonnements push', 'Push subscriptions'],
    ['Réservations annuaire', 'Directory bookings'],
    ['Traces d’acceptation des conditions', 'Terms acceptance records'],
    ['Organisations', 'Organizations'],
    ['Associations aux équipes', 'Team memberships'],
    ['Partenariats de services', 'Service partnerships'],
    ['Journal de liaison', 'Activity log'],
    ['Tâches partagées', 'Shared tasks'],
    ['Annuaire partagé', 'Shared directory'],
    ['Personnes suivies dans les équipes', 'People supported by teams'],
    ['Notes partagées', 'Shared notes'],
    ['Visites', 'Visits'],
    ['Services', 'Services'],
    ['Événements de visite', 'Visit events'],
    ['Évaluations de visite', 'Visit evaluations'],
    ['Traces d’accès au suivi', 'Access records for updates'],
    ['Messages Lia', 'Lia messages'],
    ['Senior', 'Senior'],
    ['Aidant', 'Caregiver'],
    ['Intervenant', 'Professional'],
    ['Soignant en établissement', 'Facility care staff'],
    ['Entreprise / résidence', 'Business / residence'],
    ['Premium ou essai', 'Premium or trial'],
    ['Gratuit ou formule inactive', 'Free or inactive plan'],
    ['Initiée par l’administration', 'Started by the administration'],
    ['Demandée par le titulaire', 'Requested by the account holder'],
    ['Pré-jugement indicatif uniquement : l’administration prend la décision finale.',
      'This preliminary assessment is indicative only; the administration makes the final decision.'],
    ['Analyse du', 'Assessment on'],
    ['Analyse Lia à effectuer', 'Lia assessment to be completed'],
    ['Pré-jugement Lia disponible', 'Lia preliminary assessment available'],
    ['Pré-jugement Lia', 'Lia preliminary assessment'],
    ['Actualiser le pré-jugement Lia', 'Refresh the Lia preliminary assessment'],
    ['Marquer la demande traitée', 'Mark request as processed'],
    ['Prendre en charge', 'Start processing'],
    ['Préparation du pré-jugement Lia à partir des seuls décomptes…',
      'Preparing Lia’s preliminary assessment from record counts only…'],
    ['Effectuez et examinez le pré-jugement Lia avant de confirmer la clôture.',
      'Run and review Lia’s preliminary assessment before confirming account closure.'],
    ['Pré-jugement indicatif prêt. L’administration doit vérifier les données et décider.',
      'Indicative preliminary assessment ready. An administrator must review the data and make the decision.'],
    ['Avez-vous vérifié le pré-jugement Lia et les données réelles ? La décision finale vous appartient.',
      'Have you reviewed Lia’s preliminary assessment and the actual data? The final decision is yours.'],
    ['Après vérification du pré-jugement Lia et des données réelles, décrivez les données effacées et celles conservées avec leur motif (au moins 20 caractères).',
      'After reviewing Lia’s preliminary assessment and the actual data, describe the data deleted and retained, with reasons (at least 20 characters).'],
    ['Ajoutez une note de traitement d’au moins 20 caractères.', 'Add a processing note of at least 20 characters.'],
    ['Demande prise en charge.', 'Request is being processed.'],
    ['Demande clôturée.', 'Request closed.'],
    ['Impossible de charger les demandes de clôture.', 'Unable to load account closure requests.'],
    ['Impossible de préparer le pré-jugement Lia.', 'Unable to prepare Lia’s preliminary assessment.'],
    ['Impossible de mettre à jour la demande.', 'Unable to update the request.'],
    ['Aucune demande en attente.', 'No pending requests.'],
    ['Aucune demande ne correspond à ces filtres.', 'No requests match these filters.']
  ]) assert.equal(app.window.generationLiaisonTranslate(french), english, french);
});

test('English confirmations and prompts preserve dynamic names', () => {
  const app = setup('en');
  for (const [french, english] of [
    ['Indiquez le motif de cette clôture administrative (20 caractères minimum, sans donnée privée).',
      'Enter the reason for this administrative closure (at least 20 characters, no private information).'],
    ['Clôturer le compte de {name} ? Il sera désactivé immédiatement et certaines données seront effacées sans retour possible. L’effacement complet devra être examiné par l’administration.',
      'Close {name}’s account? It will be deactivated immediately, and some data will be permanently erased. The administration must review complete erasure.'],
    ['Valider ce dossier et supprimer immédiatement les justificatifs ?', 'Approve this application and immediately delete the supporting documents?'],
    ['Refuser ce dossier et supprimer immédiatement les justificatifs ?', 'Reject this application and immediately delete the supporting documents?'],
    ['Désactiver', 'Deactivate'],
    ['Activer', 'Activate'],
    ['Désactiver manuellement cet abonnement ?', 'Manually deactivate this subscription?'],
    ['Activer manuellement cet abonnement ?', 'Manually activate this subscription?'],
    ['Suspendre le compte', 'Suspend account'],
    ['Réactiver le compte', 'Reactivate account'],
    ['Suspendre ce compte établissement ?', 'Suspend this organization account?'],
    ['Réactiver ce compte établissement ?', 'Reactivate this organization account?'],
    ['Supprimer ce contact pour tous ?', 'Delete this contact for everyone?'],
    ['Réserver ce créneau pour {name} ?', 'Book this time slot for {name}?'],
    ['Votre accès sera désactivé immédiatement. Voulez-vous transmettre cette demande de clôture et d’effacement à l’équipe ?',
      'Your access will be disabled immediately. Do you want to send this closure and erasure request to the team?'],
    ['Envoyer une copie privée à : {names} ?', 'Send a private copy to: {names}?'],
    ['Réinitialiser le mot de passe et déconnecter ce soignant ?', 'Reset this care staff member’s password and sign them out?'],
    ['Désactiver ce compte soignant et fermer ses sessions ?', 'Disable this care staff account and close its sessions?'],
    ['Réinitialiser ce mot de passe et déconnecter le résident ?', 'Reset this resident’s password and sign them out?'],
    ['Supprimer ces coordonnées ?', 'Delete these contact details?'],
    ['Désactiver votre compte et demander sa clôture ?', 'Disable your account and request its closure?'],
    ['Supprimer cette photo de l’album ?', 'Delete this photo from the album?'],
    ['Supprimer cet intervenant ?', 'Delete this professional?'],
    ['Envoyer uniquement les compteurs anonymes à Lia pour obtenir des pistes de vérification ?',
      'Send only the anonymous counters to Lia to get suggestions for checks?']
  ]) assert.equal(app.window.generationLiaisonTranslate(french), english, french);

  const template = app.window.generationLiaisonTranslate(
    'Clôturer le compte de {name} ? Il sera désactivé immédiatement et certaines données seront effacées sans retour possible. L’effacement complet devra être examiné par l’administration.'
  );
  assert.match(template.replace('{name}', 'Équipe Exemple'), /^Close Équipe Exemple’s account\?/);
});

test('English dynamic admin, task and directory text preserves inserted values', () => {
  const app = setup('en');
  for (const [french, english] of [
    ['{requests} requêtes API, {serverErrors} réponses serveur 5xx et {clientErrors} réponses 4xx. Suivi depuis {date}.',
      '{requests} API requests, {serverErrors} server 5xx responses and {clientErrors} client 4xx responses. Tracked since {date}.'],
    ['{label} : {serverErrors} réponses 5xx et {clientErrors} réponses 4xx sur {requests} requêtes.',
      '{label}: {serverErrors} 5xx responses and {clientErrors} 4xx responses across {requests} requests.'],
    ['Rendez-vous créé pour {recipient} avec {professional}.', 'Appointment created for {recipient} with {professional}.'],
    ['Dossier intervenant validé ; notification mise en file.', 'Professional application approved; notification queued.'],
    ['Dossier refusé ; notification mise en file.', 'Application rejected; notification queued.'],
    ['Rémunération pour {name}', 'Compensation for {name}'],
    ['Changer le statut du rendez-vous de {name}', 'Change the appointment status for {name}'],
    ['En attente de l’intervenant', 'Awaiting the professional'],
    ['Accepté et planifié', 'Accepted and scheduled'],
    ['Refusé', 'Declined'],
    ['Terminé', 'Completed'],
    ['Planifié', 'Scheduled'],
    ['Confirmer', 'Confirm'],
    ['Marquer réalisé', 'Mark as completed'],
    ['Nouvel horaire pour {name}', 'New time for {name}'],
    ['Intervenant pour {name}', 'Professional for {name}'],
    ['{name} (compte inactif)', '{name} (inactive account)'],
    ['Aucun signalement rouge.', 'No critical reports.'],
    ['Modifier le nombre de personnes', 'Edit the number of people'],
    ['Location : {quantity}', 'Rental: {quantity}'],
    ['Achat : {quantity}', 'Purchase: {quantity}'],
    ['Pour : {name}', 'For: {name}'],
    ['Date prévue : {date}', 'Due date: {date}'],
    ['Aucune tâche confiée pour le moment.', 'No tasks assigned yet.'],
    ['Téléphone : {phone}', 'Phone: {phone}'],
    ['À environ {distance} km · rayon indiqué : {radius} km.',
      'About {distance} km away · stated radius: {radius} km.'],
    ['Supprimer {name}', 'Delete {name}'],
    ['Début des rendez-vous le {day}', 'Appointment start time on {day}'],
    ['Fin des rendez-vous le {day}', 'Appointment end time on {day}'],
    ['Nouveau mot de passe provisoire pour {name}', 'New temporary password for {name}'],
    ['Nombre de personnes pour {name}', 'Number of people for {name}']
  ]) assert.equal(app.window.generationLiaisonTranslate(french), english, french);

  assert.equal(app.window.generationLiaisonTranslate('Pour : {name}').replace('{name}', 'Alice'), 'For: Alice');
  assert.equal(app.window.generationLiaisonTranslate('Location : {quantity}').replace('{quantity}', '2'), 'Rental: 2');
  assert.equal(app.window.generationLiaisonTranslate('Supprimer {name}').replace('{name}', 'Alice Martin'), 'Delete Alice Martin');
});

test('English live admin, weather, task and account statuses are translated', () => {
  const app = setup('en');
  for (const [french, english] of [
    ['Désactiver Lia', 'Disable Lia'],
    ['Activer Lia', 'Enable Lia'],
    ['Lia est disponible. Les consignes ci-dessous personnalisent ses réponses sans remplacer ses règles de sécurité.',
      'Lia is available. The instructions below customize her responses without replacing her safety rules.'],
    ['Clé du fournisseur IA non configurée : Lia ne répondra pas tant qu’elle n’est pas définie sur le serveur.',
      'The AI provider key is not configured: Lia cannot respond until it is set on the server.'],
    ['Intervenant : {professional} · Signalé par : {author} ({role}) · Intervention : {scheduledAt} · Signalement : {createdAt}',
      'Professional: {professional} · Reported by: {author} ({role}) · Visit: {scheduledAt} · Reported: {createdAt}'],
    ['À environ {distance} km de votre point de départ enregistré (distance à vol d’oiseau).',
      'About {distance} km from your saved starting point (straight-line distance).'],
    ['Attention : ce rendez-vous est hors de votre rayon déclaré de {radius} km.',
      'Warning: this appointment is outside your stated service radius of {radius} km.'],
    ['{type} · durée prévue {duration} min', '{type} · planned duration {duration} min'],
    ['Source indiquée : {name}', 'Source: {name}'],
    ['datée du {date}', 'dated {date}'],
    ['Intervenant : {name}', 'Professional: {name}'],
    ['Zone : {area}', 'Area: {area}'],
    ['Votre précision : {note}', 'Your note: {note}'],
    ['Photo de profil de {name}', 'Profile photo of {name}'],
    ['Compte individuel', 'Individual account'],
    ['ligne', 'row'],
    ['lignes', 'rows'],
    ['Du {start} au {end} inclus (heure de Paris).', 'From {start} to {end} inclusive (Paris time).'],
    ['Rappel d’anniversaire', 'Birthday reminder'],
    ['{name} : {age} ans aujourd’hui.', '{name} turns {age} today.'],
    ['Livraison de repas', 'Meal delivery'],
    ['Coiffure à domicile', 'Home hairdressing'],
    ['Ménage à domicile', 'Home cleaning'],
    ['Abonnement · paiement non activé', 'Subscription · payment not enabled'],
    ['Participation après prestation réalisée · paiement non activé',
      'Fee after completed service · payment not enabled'],
    ['Échéances dans les 7 prochains jours', 'Deadlines in the next 7 days'],
    ['Enregistrer les modifications', 'Save changes'],
    ['Nombre non renseigné', 'Not provided'],
    ['Sur devis', 'Quote required'],
    ['{amount} € HT / mois', '{amount} € excluding VAT / month'],
    ['Entreprise trouvée : complétez l’activité et le contact.',
      'Business found: complete the activity and contact details.'],
    ['Attention : cet établissement est fermé.', 'Warning: this facility is closed.'],
    ['Micro activé', 'Microphone on'],
    ['Son activé', 'Sound on'],
    ['Sélectionnez une personne accompagnée dans vos réglages.',
      'Select a person receiving support in your settings.'],
    ['Personne accompagnée : {name}', 'Person receiving support: {name}'],
    ['Impossible de lire ou enregistrer la commune météo. Réessayez plus tard.',
      'Unable to read or save the weather municipality. Please try again later.'],
    ['L’enregistrement de la commune est déjà en cours.', 'The municipality is already being saved.'],
    ['Enregistrement de la commune…', 'Saving municipality…'],
    ['Impossible d’enregistrer la commune météo. Réessayez plus tard.',
      'Unable to save the weather municipality. Please try again later.'],
    ['Votre profil personnel Lia est actif.', 'Your personal Lia profile is active.'],
    ['Confirmez votre consentement pour activer Lia.', 'Confirm your consent to activate Lia.'],
    ['Rendez-vous', 'Appointments'],
    ['Attribuée à', 'Assigned to'],
    ['Tâche non attribuée', 'Unassigned task'],
    ['Attribuer à une personne', 'Assign to someone'],
    ['Attribuer', 'Assign'],
    ['Chargement des personnes…', 'Loading people…'],
    ['Choisissez une personne', 'Choose a person'],
    ['Choisissez une personne.', 'Choose a person.'],
    ['Personne associée ou intervenant enregistré', 'Associated person or registered professional'],
    ['Impossible de vérifier les associations. Consultez les réglages pour réessayer.',
      'Unable to check associations. Review your settings and try again.'],
    ['Votre demande a été transmise à l’équipe.', 'Your request was sent to the team.'],
    ['Préparation des informations du jour…', 'Preparing today’s information…'],
    ['Écrivez une question avant d’envoyer.', 'Write a question before sending.'],
    ['Réponse de Lia reçue.', 'Lia’s response has arrived.'],
    ['Agenda Google connecté.', 'Google Calendar connected.'],
    ['Agenda Google connecté · point de départ à renseigner avant publication.',
      'Google Calendar connected · add a starting location before publishing.'],
    ['Agenda Google facultatif : connectez-le pour éviter les doubles réservations avec votre agenda personnel.',
      'Google Calendar is optional: connect it to avoid double bookings with your personal calendar.'],
    ['Agenda Google facultatif (non configuré pour le moment). Vos horaires suffisent pour publier.',
      'Google Calendar is optional (not configured yet). Your availability is enough to publish.'],
    ['Créneau occupé', 'Time slot unavailable'],
    ['Expiré', 'Expired'],
    ['Demande refusée', 'Request declined'],
    ['Demande de rendez-vous refusée.', 'Appointment request declined.'],
    ['Rendez-vous accepté et ajouté à votre agenda.', 'Appointment accepted and added to your calendar.'],
    ['Réponse enregistrée, mais la notification n’a pas pu être marquée comme lue.',
      'Response saved, but the notification could not be marked as read.'],
    ['Lia est désactivée. Vos préférences ont été retirées.', 'Lia is disabled. Your preferences have been removed.'],
    ['Aucun accès résident.', 'No resident access.'],
    ['Aucune coordonnée enregistrée.', 'No contact details saved.'],
    ['Nombre de personnes non renseigné.', 'Number of people not provided.'],
    ['Nombre de personnes déclaré par l’administration : {count}.',
      'Number of people reported by the administration: {count}.'],
    ['Demande de clôture enregistrée.', 'Closure request saved.'],
    ['Déconnexion réussie', 'Signed out successfully.'],
    ['Compte désactivé côté serveur. Vérifiez la désactivation des notifications sur cet appareil.',
      'Account disabled on the server. Check that notifications are disabled on this device.'],
    ['Déconnecté localement, mais le serveur n’a pas confirmé la fermeture ou la désactivation push.',
      'Signed out locally, but the server did not confirm sign-out or push notification deactivation.'],
    ['E-mail : prêt · SMS : prêt.', 'Email: ready · SMS: ready.'],
    ['E-mail : prêt · SMS : non configuré.', 'Email: ready · SMS: not configured.'],
    ['E-mail : non configuré · SMS : prêt.', 'Email: not configured · SMS: ready.'],
    ['E-mail : non configuré · SMS : non configuré.', 'Email: not configured · SMS: not configured.'],
    ['Tâche', 'Task'],
    ['Recommandation médicale retranscrite', 'Transcribed medical recommendation'],
    ['À suivre', 'Follow-up'],
    ['Téléphone d’urgence', 'Emergency phone'],
    ['Rémunération à définir', 'Payment terms to be determined'],
    ['🟠 À améliorer', '🟠 Needs improvement'],
    ['🔴 Problème', '🔴 Issue'],
    ['Autorisation retirée', 'Permission withdrawn'],
    ['Partage autorisé', 'Sharing authorized'],
    ['Liste enregistrée.', 'List saved.'],
    ['La version précédente a été enregistrée. Enregistrez vos nouvelles modifications.',
      'The previous version was saved. Save your latest changes.']
  ]) assert.equal(app.window.generationLiaisonTranslate(french), english, french);

  assert.equal(app.window.generationLiaisonTranslate('Personne accompagnée : {name}')
    .replace('{name}', 'Alice Martin'), 'Person receiving support: Alice Martin');
  assert.equal(app.window.generationLiaisonTranslate('Nombre de personnes déclaré par l’administration : {count}.')
    .replace('{count}', 12), 'Number of people reported by the administration: 12.');
  assert.equal(app.window.generationLiaisonTranslate('À environ {distance} km de votre point de départ enregistré (distance à vol d’oiseau).')
    .replace('{distance}', 15), 'About 15 km from your saved starting point (straight-line distance).');
  const photoOwner = '$& Alice';
  assert.equal(app.window.generationLiaisonTranslate('Photo de profil de {name}')
    .replace('{name}', () => photoOwner), `Profile photo of ${photoOwner}`);
  assert.equal(app.window.generationLiaisonTranslate('Du {start} au {end} inclus (heure de Paris).')
    .replace('{start}', () => '2026-11-30').replace('{end}', () => '2026-12-06'),
  'From 2026-11-30 to 2026-12-06 inclusive (Paris time).');
});

test('English establishment tariffs translate without changing their amounts', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = page.indexOf('    function establishmentTariff(count)');
  const end = page.indexOf('    async function loadEstablishments', start);
  assert.ok(start >= 0 && end > start);
  const app = setup('en');
  const context = { window: app.window };
  vm.runInNewContext(page.slice(start, end), context);
  assert.equal(context.establishmentTariff(null), 'Not provided');
  assert.equal(context.establishmentTariff(5), '29 € excluding VAT / month');
  assert.equal(context.establishmentTariff(101), 'Quote required');
  app.window.generationLiaisonSetLanguage('fr');
  assert.equal(context.establishmentTariff(5), '29 € HT / mois');
});

test('English daily recipes translate and refresh when the language changes', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = page.indexOf('    let dateRecetteAffichee =');
  const end = page.indexOf('    function authHeaders', start);
  assert.ok(start >= 0 && end > start);
  assert.match(page, /addEventListener\('generationliaisonlanguagechange', actualiserRecetteDuJour\)/);
  const app = setup('fr');
  app.window.GenerationLiaisonDiscoveryCatalog = require('../discovery-catalog');
  const nodes = new Map();
  let date = '1970-01-01';
  let preferences = null;
  for (const role of ['senior', 'aidant', 'aidant-no-senior']) {
    nodes.set(`${role}-recipe-title`, { textContent: '' });
    nodes.set(`${role}-recipe-content`, { textContent: '' });
  }
  const context = {
    window: app.window,
    document: { getElementById: id => nodes.get(id) },
    dateCheckinBienEtre: () => date,
    centresInteretEffectifs: () => preferences
  };
  vm.runInNewContext(page.slice(start, end), context);
  app.window.addEventListener('generationliaisonlanguagechange', context.actualiserRecetteDuJour);
  app.window.generationLiaisonSetLanguage('en');
  const setDay = index => {
    date = new Date(index * 86400000).toISOString().slice(0, 10);
    context.actualiserRecetteDuJour();
  };
  const assertRecipe = (title, language) => {
    assert.equal(nodes.get('senior-recipe-title').textContent, title);
    assert.match(nodes.get('senior-recipe-content').textContent,
      language === 'en' ? /^Serves 2/ : /^Pour 2 personnes/);
  };
  const savoryRecipes = [
    'Zucchini omelet',
    'Carrot and potato soup',
    'Tomato and basil pasta',
    'Apple and pear compote',
    'Rice with peas and carrots',
    'Potatoes with soft cheese and chives',
    'White beans with tomatoes'
  ];
  savoryRecipes.forEach((title, index) => {
    setDay(index);
    assertRecipe(title, 'en');
  });
  preferences = ['sucre'];
  ['Apple and pear compote', 'Fruit yogurt', 'Cinnamon bananas', 'Baked apple'].forEach((title, index) => {
    setDay(index);
    assertRecipe(title, 'en');
  });

  preferences = null;
  for (const [title, content] of app.window.GenerationLiaisonDiscoveryCatalog.all.recette) {
    assert.notEqual(app.window.generationLiaisonTranslate(title), title, title);
    assert.match(app.window.generationLiaisonTranslate(content), /^Serves 2/, title);
  }
  app.window.generationLiaisonSetLanguage('fr');
  setDay(0);
  assertRecipe('Omelette aux courgettes', 'fr');
});

test('English composer placeholders and emoji controls have accessible labels', () => {
  const app = setup('en');
  for (const [french, english] of [
    ['Exemple : réponses courtes et simples', 'Example: short and simple replies'],
    ['Exemple : réponses courtes, me tutoyer, rappeler mes tâches autorisées.',
      'Example: use short replies, address me informally, and remind me of my approved tasks.'],
    ['Ajouter un emoji', 'Add an emoji'],
    ['Ajouter sourire', 'Add a smiling face emoji'],
    ['Ajouter rire', 'Add a laughing face emoji'],
    ['Ajouter cœur', 'Add a heart emoji'],
    ['Ajouter pouce en l’air', 'Add a thumbs-up emoji'],
    ['Ajouter bravo', 'Add a clapping hands emoji'],
    ['Ajouter merci', 'Add a thank-you emoji'],
    ['Ajouter fleur', 'Add a flower emoji'],
    ['Ajouter soleil', 'Add a sun emoji']
  ]) assert.equal(app.window.generationLiaisonTranslate(french), english, french);
});

test('English account, call and service status messages translate', () => {
  const app = setup('en');
  for (const [french, english] of [
    ['Choisissez une formule.', 'Choose a subscription plan.'],
    ['Abonnement mis à jour.', 'Subscription updated.'],
    ['Le motif doit contenir de 20 à 500 caractères.', 'The reason must be between 20 and 500 characters.'],
    ['Clôture administrative lancée. Le compte est désactivé ; le traitement reste à examiner.',
      'Administrative closure started. The account is disabled; the request still needs review.'],
    ['Lien d’inscription copié.', 'Sign-up link copied.'],
    ['La copie automatique est indisponible : copiez le lien sélectionné.',
      'Automatic copying is unavailable: copy the selected link.'],
    ['Reconnectez-vous et saisissez le code secret d’administration.',
      'Sign in again and enter the administrative secret code.'],
    ['Appel terminé', 'Call ended'],
    ['Connectez-vous pour lancer un appel.', 'Sign in to start a call.'],
    ['Aucun appel actif pour modifier le micro.', 'There is no active call to change the microphone.'],
    ['Aucun appel actif pour modifier la caméra.', 'There is no active call to change the camera.'],
    ['Profil annuaire enregistré', 'Directory profile saved'],
    ['Choisissez une date pour consulter les disponibilités.', 'Choose a date to view availability.'],
    ['Sélectionnez d’abord une personne accompagnée.', 'First select a person receiving support.'],
    ['Demande envoyée : le créneau est réservé provisoirement 15 minutes.',
      'Request sent: the time slot is reserved temporarily for 15 minutes.'],
    ['Transmission enregistrée', 'Update saved'],
    ['Demande envoyée au partenaire', 'Request sent to the partner'],
    ['Information transmise à l’équipe', 'Information sent to the team'],
    ['Justificatifs envoyés', 'Documents submitted'],
    ['Sélectionnez une personne et confirmez son accord pour enregistrer son domicile.',
      'Select a person and confirm their consent before saving their home address.'],
    ['Intervenant ajouté à l’équipe', 'Professional added to the team'],
    ['Partenaire ajouté au catalogue', 'Partner added to the directory'],
    ['Demande de partage créée', 'Sharing request created'],
    ['Coordonnées enregistrées', 'Contact details saved'],
    ['Votre mot de passe est enregistré, mais la demande de partage est indisponible. Réessayez dans le carnet de votre établissement.',
      'Your password is saved, but the sharing request is unavailable. Try again from your organization’s journal.'],
    ['Complétez votre e-mail et votre mot de passe', 'Enter your email address and password.'],
    ['Connexion réussie', 'Signed in successfully.'],
    ['Complétez les champs et choisissez un mot de passe de 12 caractères minimum.',
      'Complete all fields and choose a password with at least 12 characters.'],
    ['Ajoutez la pièce d’identité et le Kbis pour soumettre votre dossier.',
      'Add your identity document and Kbis extract to submit your application.'],
    ['Action enregistrée', 'Action saved'],
    ['Commande envoyée', 'Order sent'],
    ['Appel vidéo lancé', 'Video call started'],
    ['Appel vidéo lancé avec {name}', 'Video call started with {name}'],
    ['En attente de réponse du partenaire', 'Waiting for a response from the partner'],
    ['Rendez-vous confirmé', 'Appointment confirmed'],
    ['Prestation réalisée', 'Service completed'],
    ['Rendez-vous annulé', 'Appointment cancelled'],
    ['Statut inconnu', 'Unknown status'],
    ['Statut : {status}', 'Status: {status}'],
    ['Statut du rendez-vous : {status}.', 'Appointment status: {status}.']
  ]) assert.equal(app.window.generationLiaisonTranslate(french), english, french);
  assert.equal(app.window.generationLiaisonTranslate('Appel vidéo lancé avec {name}').replace('{name}', 'Alice'), 'Video call started with Alice');
});

test('account closure API fallback errors translate to English', () => {
  const app = setup('en');
  for (const [french, english] of [
    ['Impossible de charger les demandes de clôture.', 'Unable to load account closure requests.'],
    ['Impossible de préparer l’analyse IA de cette demande.', 'Unable to prepare the AI analysis for this request.'],
    ['Impossible de mettre à jour la demande de clôture.', 'Unable to update the closure request.']
  ]) {
    assert.equal(app.window.generationLiaisonTranslateError(french), english, french);
  }
});

test('concurrent authentication error translates to English', () => {
  const app = setup('en');
  assert.equal(app.window.generationLiaisonTranslateError('Une connexion ou création de compte est déjà en cours.'),
    'A sign-in or account creation is already in progress.');
});

test('tablet address validation is translated for both form and server errors', () => {
  const app = setup('en');
  for (const [message, expected] of [
    ['Complétez toute votre adresse postale.', 'Complete your full postal address.'],
    ['Indiquez votre choix concernant la tablette.', 'Choose your tablet preference.']
  ]) {
    assert.equal(app.window.generationLiaisonTranslate(message), expected);
    assert.equal(app.window.generationLiaisonTranslateError(message), expected);
  }
});

test('push session conflict translates to English', () => {
  const app = setup('en');
  assert.equal(app.window.generationLiaisonTranslateError(
    'Cet appareil est utilisé par une autre session. Reconnectez-vous avant de modifier les notifications.'
  ), 'This device is used by another session. Sign in again before changing notifications.');
  assert.equal(app.window.generationLiaisonTranslateError(
    'Cet appareil a été réinscrit ou est utilisé par une autre session. Actualisez ses réglages de notifications.'
  ), 'This device was registered again or is used by another session. Refresh its notification settings.');
});

test('stale session warning translates to English', () => {
  const app = setup('en');
  assert.equal(app.window.generationLiaisonTranslate('La session a changé. Rechargez la page avant de continuer.'),
    'The session has changed. Reload the page before continuing.');
});

test('stale journal warning translates to English', () => {
  const app = setup('en');
  assert.equal(app.window.generationLiaisonTranslate('Le carnet a changé. Actualisez-le avant de continuer.'),
    'The journal has changed. Refresh it before continuing.');
});

test('account creation refresh warning translates to English', () => {
  const app = setup('en');
  assert.equal(app.window.generationLiaisonTranslate('Compte créé. Identifiant : {identifier}. Actualisation impossible ; vérifiez la liste avant de réessayer.'),
    'Account created. Identifier: {identifier}. Refresh failed; check the list before trying again.');
});

test('notification draft warning translates to English', () => {
  const app = setup('en');
  assert.equal(app.window.generationLiaisonTranslate('Préférences enregistrées. Les modifications récentes ne sont pas encore enregistrées.'),
    'Preferences saved. Recent changes have not been saved yet.');
});

test('push session registration warning translates to English', () => {
  const app = setup('en');
  assert.equal(app.window.generationLiaisonTranslate('Cet appareil n’est pas inscrit pour cette session. Activez les notifications dans les réglages.'),
    'This device is not registered for this session. Enable notifications in settings.');
});

test('senior access and removal queues translate their user-facing labels and errors', () => {
  const app = setup('en');
  for (const [french, english] of [
    ['Demandes d’accès des aidants', 'Caregiver access requests'],
    ['Le senior peut normalement accepter lui-même. En cas d’oubli, confirmez uniquement après avoir vérifié son accord directement auprès de lui. Cette action ne donne pas accès à ses contenus privés à l’administration.',
      'The person can normally accept the request themselves. If they forget, confirm only after checking their agreement directly with them. This does not give administrators access to private content.'],
    ['Rechercher un nom ou un e-mail', 'Search by name or email'],
    ['Aucune demande d’accès en cours.', 'No pending access requests.'],
    ['Demandes d’accès en cours', 'Pending access requests'],
    ['Demandes affichées', 'Requests shown'],
    ['Demande reçue le', 'Request received on'],
    ['Comment avez-vous vérifié l’accord du senior ?', 'How did you verify the person’s agreement?'],
    ['Indiquez le mode de vérification, sans donnée de santé ni information privée (20 caractères minimum).',
      'Describe how you verified it, without health or private information (at least 20 characters).'],
    [' Je confirme avoir vérifié l’accord du senior.', ' I confirm that I verified the person’s agreement.'],
    ['Confirmer à la place du senior', 'Confirm on the person’s behalf'],
    ['Confirmer cet accès après avoir vérifié l’accord du senior ?', 'Confirm this access after verifying the person’s agreement?'],
    ['Accord confirmé et accès activé.', 'Agreement confirmed and access activated.'],
    ['Impossible de confirmer la demande.', 'Unable to confirm the request.'],
    ['Impossible de charger les demandes d’accès.', 'Unable to load access requests.'],
    ['Demandes de retrait d’accès', 'Access removal requests'],
    ['Pour une demande du senior, l’accès est suspendu : envoyez-lui le code de confirmation par e-mail. Pour une demande de l’aidant, retirez l’association depuis ce tableau.',
      'For a senior’s request, access is suspended: send them a confirmation code by email. For a caregiver’s request, remove the link from this panel.'],
    ['Filtrer les demandes de retrait', 'Filter removal requests'],
    ['Toutes', 'All'],
    ['Demandées par le senior', 'Requested by the person'],
    ['Demandées par l’aidant', 'Requested by the caregiver'],
    ['Aucune demande ne correspond à ces filtres.', 'No requests match these filters.'],
    ['Le senior doit accepter la demande de l’aidant dans son espace.', 'The senior must accept the caregiver’s request in their account.'],
    ['Aucune demande de retrait en cours.', 'No pending removal requests.'],
    ['Demandé par le senior : accès suspendu.', 'Requested by the senior: access suspended.'],
    ['Demandé par l’aidant.', 'Requested by the caregiver.'],
    ['Envoyer le code par e-mail', 'Send code by email'],
    ['Renvoyer le code par e-mail', 'Resend code by email'],
    ['Code envoyé le', 'Code sent on'],
    ['valable jusqu’au', 'valid until'],
    ['expiré le', 'expired on'],
    ['validité inconnue', 'validity unknown'],
    ['Retirer l’association', 'Remove link'],
    ['Envoyer un code au senior ?', 'Send the senior a code?'],
    ['Retirer cette association ?', 'Remove this link?'],
    ['Code envoyé au senior.', 'Code sent to the senior.'],
    ['Association retirée.', 'Link removed.']
  ]) assert.equal(app.window.generationLiaisonTranslate(french), english, french);

  assert.equal(app.window.generationLiaisonTranslateError('Impossible de traiter la demande.'),
    'Unable to process the request.');
  assert.equal(app.window.generationLiaisonTranslateError('Impossible de charger les demandes d’accès.'),
    'Unable to load access requests.');
  assert.equal(app.window.generationLiaisonTranslateError('Impossible de confirmer la demande.'),
    'Unable to confirm the request.');
  assert.equal(app.window.generationLiaisonTranslateError('Impossible de demander le retrait.'),
    'Unable to request removal.');
  assert.equal(app.window.generationLiaisonTranslateError('Impossible de charger les demandes de retrait.'),
    'Unable to load access removal requests.');
  assert.equal(app.window.generationLiaisonTranslateError('Impossible d’envoyer le code de confirmation.'),
    'Unable to send the confirmation code.');
});

test('admin error display preserves unknown server details after translating known errors', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = page.indexOf('    function setStatus(message, isError = false, translate = true)');
  const end = page.indexOf("    document.getElementById('login-form')", start);
  assert.ok(start >= 0 && end > start);
  const app = setup('en');
  const status = { textContent: '', style: {} };
  const context = { window: app.window, document: { getElementById: () => status } };
  vm.runInNewContext(page.slice(start, end), context);
  const known = new Error('Votre session a expiré. Reconnectez-vous.');
  context.setStatus(app.window.generationLiaisonTranslateError(known.message), true, false);
  assert.equal(status.textContent, 'Your session has expired. Sign in again.');
  assert.equal(known.message, 'Votre session a expiré. Reconnectez-vous.');
  const unknown = new Error('Votre réponse');
  context.setStatus(app.window.generationLiaisonTranslateError(unknown.message), true, false);
  assert.equal(status.textContent, 'Votre réponse');
});

test('English task loading errors translate the fallback but preserve server details', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = page.indexOf('    async function chargerTachesPartagees(role)');
  const end = page.indexOf('    async function modifierTachePartagee(', start);
  assert.ok(start >= 0 && end > start);
  const app = setup('en');
  const status = { textContent: '' };
  const list = { replaceChildren() {} };
  let failure = new Error('');
  const context = {
    window: app.window,
    document: { getElementById: id => id.endsWith('-status') ? status : list },
    planningRequest: async () => { throw failure; }
  };
  vm.runInNewContext(`let sharedTasksLoadId = 0; ${page.slice(start, end)}`, context);
  await context.chargerTachesPartagees('aidant');
  assert.equal(status.textContent, 'Unable to load tasks.');
  failure = new Error('Détail du serveur');
  await context.chargerTachesPartagees('aidant');
  assert.equal(status.textContent, 'Détail du serveur');
});

test('professional verification status and required documents are displayed in English', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = page.indexOf('    async function chargerProfessionalVerificationDocuments()');
  const end = page.indexOf('    async function envoyerJustificatifsProfessionnels(', start);
  assert.ok(start >= 0 && end > start);
  const app = setup('en');
  const status = { textContent: '' }, message = { textContent: '' };
  let verificationStatus = 'pending';
  let failure;
  const context = {
    window: app.window,
    document: { getElementById: id => id.endsWith('-status') ? status : message },
    planningRequest: async () => {
      if (failure) throw failure;
      return { documents: [{ type: 'identity' }], verificationStatus };
    }
  };
  vm.runInNewContext(`let verificationDocumentsLoadId = 0; ${page.slice(start, end)}`, context);
  await context.chargerProfessionalVerificationDocuments();
  assert.equal(status.textContent, 'Documents received: identity ✓ · Kbis required.');
  assert.match(message.textContent, /awaiting manual verification/);
  verificationStatus = 'rejected';
  await context.chargerProfessionalVerificationDocuments();
  assert.match(message.textContent, /needs more information/);
  failure = new Error('Votre session a expiré. Reconnectez-vous.');
  await context.chargerProfessionalVerificationDocuments();
  assert.equal(status.textContent, 'Your session has expired. Sign in again.');
  assert.equal(failure.message, 'Votre session a expiré. Reconnectez-vous.');
  failure = new Error('Votre réponse');
  await context.chargerProfessionalVerificationDocuments();
  assert.equal(status.textContent, 'Votre réponse');
  app.window.generationLiaisonSetLanguage('fr');
  failure = new Error('Votre session a expiré. Reconnectez-vous.');
  await context.chargerProfessionalVerificationDocuments();
  assert.equal(status.textContent, failure.message);
});

test('professional document validation translates without modifying selected files', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = page.indexOf('    async function envoyerJustificatifsProfessionnels(');
  const end = page.indexOf('    async function chargerLegalGuardianDocuments()', start);
  assert.ok(start >= 0 && end > start);
  const app = setup('en');
  const context = { window: app.window };
  vm.runInNewContext(page.slice(start, end), context);
  const file = { type: 'text/plain', size: 10 };
  const input = { files: [file], value: 'unchanged' };
  const container = { querySelectorAll: () => [input] };
  await assert.rejects(context.envoyerJustificatifsProfessionnels(container, true), /identity document and Kbis/);
  await assert.rejects(context.envoyerJustificatifsProfessionnels(container), /PDF, JPEG, or PNG/);
  assert.equal(input.files[0], file);
  assert.equal(input.value, 'unchanged');
  app.window.generationLiaisonSetLanguage('fr');
  await assert.rejects(context.envoyerJustificatifsProfessionnels(container, true), /pièce d’identité et le Kbis/);
});

test('notification settings switch language without reloading or replacing edited values', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = page.indexOf('    function afficherTexteNotification(element, texte)');
  const end = page.indexOf('    async function activerNotificationsPush(button)', start);
  assert.ok(start >= 0 && end > start);
  const app = setup('en');
  const fields = new Map();
  const form = { querySelector: key => {
    if (!fields.has(key)) fields.set(key, {});
    return fields.get(key);
  } };
  const pushButton = { dataset: {} };
  const status = { dataset: {} };
  const channels = { dataset: {} };
  let requests = 0;
  const context = {
    window: app.window,
    document: {
      querySelector: selector => selector.startsWith('.notification-preferences-form') ? form
        : selector.startsWith('.enable-push-button') ? pushButton
        : selector.endsWith('.push-status') ? status : channels,
      querySelectorAll: () => [pushButton, status, channels]
    },
    connectedUser: { id: 'user', role: 'senior' },
    authHeaders: () => ({ Authorization: 'Bearer session' }), notificationPreferencesRevision: 0, notificationPreferencesSaving: null,
    notificationPreferencesSession: { userId: 'user', role: 'senior', authorization: 'Bearer session' },
    notificationPushOperations: new Set(), notificationPushLanguageSyncs: new Map(), notificationPushRevision: 0, notificationPushUnavailableAuthorization: null,
    localStorage: { getItem: () => null },
    PUSH_TOKEN_KEY: 'push',
    planningRequest: async url => {
      requests++;
      return url.endsWith('/preferences')
        ? { phone: 'original', emailEnabled: false, smsEnabled: false }
        : { channels: { email: true, sms: false, webPush: true } };
    }
  };
  vm.runInNewContext(page.slice(start, end), context);
  await context.chargerPreferencesNotification();
  assert.equal(pushButton.textContent, 'Enable notifications on this device');
  assert.equal(status.textContent, 'Push notifications are ready to be enabled on this device.');
  assert.equal(channels.textContent, 'Email: ready · SMS: not configured.');
  fields.get('[data-notification-phone]').value = 'unsaved edit';
  fields.get('[data-email-enabled]').checked = true;
  app.window.generationLiaisonSetLanguage('fr');
  context.actualiserLangueNotifications();
  assert.equal(pushButton.textContent, 'Activer les notifications sur cet appareil');
  assert.equal(status.textContent, 'Les notifications push sont prêtes à être activées sur cet appareil.');
  assert.equal(fields.get('[data-notification-phone]').value, 'unsaved edit');
  assert.equal(fields.get('[data-email-enabled]').checked, true);
  assert.equal(requests, 2);
  status.textContent = 'Message serveur personnalisé';
  app.window.generationLiaisonSetLanguage('en');
  context.actualiserLangueNotifications();
  assert.equal(status.textContent, 'Message serveur personnalisé');
  assert.equal(pushButton.textContent, 'Enable notifications on this device');
});

test('push subscriptions follow the selected language on that device', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = page.indexOf('    async function synchroniserLangueAbonnementPush()');
  const end = page.indexOf('    async function chargerPreferencesNotification()', start);
  assert.ok(start >= 0 && end > start);
  const calls = [];
  let authorization = 'Bearer session';
  const context = {
    connectedUser: { id: 'user-1', role: 'senior' },
    authHeaders: () => ({ Authorization: authorization }),
    notificationPreferencesSession: { userId: 'user-1', role: 'senior', authorization },
    notificationPushOperations: new Set(), notificationPushLanguageSyncs: new Map(), notificationPushRevision: 0, notificationPushUnavailableAuthorization: null,
    document: { documentElement: { lang: 'en' } },
    localStorage: { getItem: () => JSON.stringify({ platform: 'web', token: '{"endpoint":"https://example.test"}' }) },
    PUSH_TOKEN_KEY: 'push-subscription',
    planningRequest: async (url, options) => calls.push({ url, options }),
    console
  };
  vm.runInNewContext(page.slice(start, end), context);
  await context.synchroniserLangueAbonnementPush();
  assert.equal(calls[0].options.method, 'PATCH');
  assert.equal(calls[0].options.body.language, 'en');
  context.document.documentElement.lang = 'fr';
  await context.synchroniserLangueAbonnementPush();
  assert.equal(calls[1].options.body.language, 'fr');
  context.notificationPushOperations.add(authorization);
  await context.synchroniserLangueAbonnementPush();
  assert.equal(calls.length, 2);
  context.notificationPushOperations.delete(authorization);
  authorization = 'Bearer newer-session';
  await context.synchroniserLangueAbonnementPush();
  assert.equal(calls.length, 2);
  assert.match(page, /addEventListener\('generationliaisonlanguagechange', synchroniserLangueAbonnementPush\)/);
});

test('notification availability and permission failures are clear in English', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const helpers = page.slice(page.indexOf('    function afficherTexteNotification(element, texte)'),
    page.indexOf('    async function demanderNotificationsAutomatiquement(user)'));
  const settings = page.slice(page.indexOf('    async function synchroniserLangueAbonnementPush()'),
    page.indexOf('    function cleVapidVersOctets(value)'));
  const app = setup('en');
  let platform = 'android';
  let token = null;
  const form = { querySelector: () => ({}) };
  const button = { dataset: { role: 'senior' } };
  const status = { dataset: {} };
  const channels = { dataset: {} };
  app.window.Capacitor = { getPlatform: () => platform };
  const context = {
    window: app.window,
    document: { querySelector: selector => selector.startsWith('.notification-preferences-form') ? form
      : selector.startsWith('.enable-push-button') ? button
      : selector.endsWith('.push-status') ? status : channels },
    connectedUser: { id: 'user', role: 'senior' },
    authHeaders: () => ({ Authorization: 'Bearer session' }), notificationPreferencesRevision: 0, notificationPreferencesSaving: null,
    notificationPreferencesSession: { userId: 'user', role: 'senior', authorization: 'Bearer session' },
    notificationPushOperations: new Set(), notificationPushLanguageSyncs: new Map(), notificationPushRevision: 0, notificationPushUnavailableAuthorization: null,
    localStorage: { getItem: key => key === 'push' ? token : null },
    PUSH_TOKEN_KEY: 'push',
    planningRequest: async url => url.endsWith('/preferences')
      ? { phone: '', emailEnabled: false, smsEnabled: false }
      : { channels: { email: false, sms: false, nativePush: true } },
    showToast() {}
  };
  vm.runInNewContext(helpers + settings, context);
  await context.chargerPreferencesNotification();
  assert.equal(channels.textContent, 'Email: not configured · SMS: not configured.');
  assert.equal(button.textContent, 'Enable notifications on this device');
  token = 'existing';
  await context.chargerPreferencesNotification();
  assert.equal(button.textContent, 'Disable notifications on this device');
  assert.equal(status.textContent, 'This device is registered for push notifications.');
  token = null;
  platform = 'ios';
  await context.chargerPreferencesNotification();
  assert.equal(button.disabled, true);
  assert.match(status.textContent, /iPhone app are not yet available/);
  await context.activerNotificationsPush(button);
  assert.equal(status.textContent, 'Notifications in the iPhone app are not yet available.');
  assert.equal(button.disabled, true);
});

test('account activation identifies the language of its legal documents', () => {
  const resetPage = fs.readFileSync(path.join(__dirname, '..', 'reset-password.html'), 'utf8');
  assert.match(resetPage, /<form id="reset-form"[^>]*>[\s\S]*leurs traductions anglaises sont provisoires\.[\s\S]*<\/form>/);
});

test('the Android installation guide translates its security warning', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'aide-installation-android.html'), 'utf8');
  assert.match(page, /<script src="\/language\.js"><\/script>/);
  const warning = page.match(/<h2>2\. Vérifier la source<\/h2><p>([^<]+)<\/p>/)[1];
  const app = setup('en', [warning]);
  assert.match(app.nodes[0].textContent, /Do not allow it if you are unsure/);
  app.window.generationLiaisonSetLanguage('fr');
  assert.equal(app.nodes[0].textContent, warning);
});

test('changing language preserves the active color and riddle games', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = page.indexOf("    let couleurJeu = 'Rouge';");
  const end = page.indexOf('    function annulerDicteeMessage()', start);
  assert.ok(start >= 0 && end > start);
  const app = setup();
  const elements = {};
  const context = {
    window: app.window,
    document: { getElementById: id => elements[id] ||= {
      textContent: '', attributes: {},
      setAttribute(name, value) { this.attributes[name] = value; }
    } },
    Math: { random: () => 0, floor: Math.floor }
  };
  vm.runInNewContext(page.slice(start, end), context);
  context.nouvelleCouleur();
  context.nouvelleDevinette();
  context.repondreDevinette(0);
  context.indiceDevinette();
  context.devinerNombre(2);
  assert.match(elements['color-game-question'].textContent, /Bleu/);
  assert.equal(elements['riddle-game-label-1'].textContent, 'La banane');
  app.window.generationLiaisonSetLanguage('en');
  context.traduireTextesJeux();
  assert.equal(elements['color-game-question'].textContent, 'Choose the word: Blue');
  assert.equal(elements['riddle-game-label-1'].textContent, 'The banana');
  assert.match(elements['riddle-game-status'].textContent, /try again/);
  assert.equal(elements['riddle-game-hint'].textContent, 'Hint: You peel it before eating it.');
  assert.equal(elements['number-game-status'].textContent, 'The number is less than 2.');
  assert.equal(elements['number-game-range'].textContent, 'Possible numbers: 1 to 1.');
  assert.equal(elements['number-2'].attributes['aria-label'], 'Number 2, already ruled out');
  context.repondreDevinette(1);
  assert.match(elements['riddle-game-status'].textContent, /Well done/);
  app.window.generationLiaisonSetLanguage('fr');
  context.traduireTextesJeux();
  assert.equal(elements['color-game-question'].textContent, 'Choisissez le mot : Bleu');
  assert.equal(elements['riddle-game-label-1'].textContent, 'La banane');
  assert.match(elements['riddle-game-status'].textContent, /Bravo/);
  assert.equal(elements['riddle-game-hint'].textContent, 'Indice : On l’épluche avant de le manger.');
  assert.equal(elements['number-game-range'].textContent, 'Nombres possibles : 1 à 1.');
  assert.equal(elements['number-2'].attributes['aria-label'], 'Nombre 2, déjà écarté');
  context.nouvelleDevinette();
  assert.equal(elements['riddle-game-hint'].textContent, '');
  app.window.generationLiaisonSetLanguage('en');
  for (let i = 0; i < 9; i++) {
    vm.runInNewContext(`devinetteCourante = ${i}`, context);
    context.indiceDevinette();
    const clue = vm.runInNewContext('devinettesJeu[devinetteCourante].indice', context);
    assert.notEqual(app.window.generationLiaisonTranslate(clue), clue);
    assert.equal(elements['riddle-game-hint'].textContent, `Hint: ${app.window.generationLiaisonTranslate(clue)}`);
  }
});

test('changing language keeps board positions and updates accessible game labels', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = page.indexOf("    let couleurJeu = 'Rouge';");
  const end = page.indexOf('    function annulerDicteeMessage()', start);
  const app = setup();
  app.window.generationLiaisonSetLanguage('en');
  assert.equal(app.window.generationLiaisonTranslate('Paires trouvées : 0 sur 4.'), 'Pairs found: 0 out of 4.');
  app.window.generationLiaisonSetLanguage('fr');
  const node = () => ({
    textContent: '', children: [], attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    replaceChildren() { this.children = []; },
    append(child) { this.children.push(child); },
    appendChild(child) { this.children.push(child); }
  });
  const elements = {};
  const context = {
    window: app.window,
    document: {
      getElementById: id => elements[id] ||= node(),
      createElement: node,
      createElementNS: node
    },
    Math: { random: () => 0, floor: Math.floor }
  };
  vm.runInNewContext(page.slice(start, end), context);
  context.nouveauMorpion();
  context.jouerMorpion(4);
  context.retournerCarte(0);
  context.nouveauSudoku();
  context.nouvelleSuite();
  elements['sequence-answer'].value = '32';
  const cells = elements['sudoku-grid'].children;
  const editable = cells.find(cell => !cell.readOnly);
  editable.value = '3';
  app.window.generationLiaisonSetLanguage('en');
  context.traduireTextesJeux();
  assert.equal(elements['morpion-4'].textContent, 'X');
  assert.equal(elements['morpion-4'].attributes['aria-label'], 'Row 2, column 2: cross');
  assert.equal(elements['memory-0'].attributes['aria-label'], 'Card 1: Apple');
  context.retournerCarte(6);
  assert.equal(elements['memory-progress'].textContent, 'Pairs found: 1 out of 4.');
  app.window.generationLiaisonSetLanguage('fr');
  context.traduireTextesJeux();
  assert.equal(elements['memory-progress'].textContent, 'Paires trouvées : 1 sur 4.');
  app.window.generationLiaisonSetLanguage('en');
  context.traduireTextesJeux();
  assert.equal(editable.value, '3');
  assert.match(editable.attributes['aria-label'], /^Row .*to be filled in$/);
  assert.match(elements['sudoku-status'].textContent, /^Fill the white cells/);
  assert.equal(elements['sequence-answer'].value, '32');
  assert.match(elements['sequence-hint'].textContent, /^Hint:/);
  editable.value = 'x';
  context.verifierCasesSudoku();
  assert.match(elements['sudoku-status'].textContent, /^Row .*enter a digit from 1 to 6/);
  app.window.generationLiaisonSetLanguage('fr');
  context.traduireTextesJeux();
  assert.match(elements['sudoku-status'].textContent, /^Ligne .*entrez un chiffre de 1 à 6/);
  assert.equal(editable.value, 'x');
  app.window.generationLiaisonSetLanguage('en');
  context.traduireTextesJeux();
  elements['morpion-next-mode'].value = 'deux';
  context.nouveauMorpion();
  context.jouerMorpion(0);
  assert.equal(elements['morpion-current-mode'].textContent, 'Current game: two players on this device.');
  assert.equal(elements['morpion-status'].textContent, 'Circles to play (O).');
  app.window.generationLiaisonSetLanguage('fr');
  context.traduireTextesJeux();
  assert.equal(elements['morpion-0'].textContent, 'X');
  assert.equal(elements['morpion-status'].textContent, 'Aux ronds de jouer (O).');
  context.jouerMorpion(1);
  assert.equal(elements['morpion-1'].textContent, 'O');
  assert.equal(elements['morpion-2'].textContent, '');
});

test('word search keeps its language and progress when the interface language changes', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = page.indexOf("    let couleurJeu = 'Rouge';");
  const end = page.indexOf('    function annulerDicteeMessage()', start);
  const app = setup('en');
  const node = () => ({
    textContent: '', children: [], attributes: {}, handlers: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(name, handler) { this.handlers[name] = handler; },
    replaceChildren() { this.children = []; },
    append(child) { this.children.push(child); }
  });
  const elements = {};
  const context = {
    window: app.window,
    document: { getElementById: id => elements[id] ||= node(), createElement: node },
    Math: { random: () => 0, floor: Math.floor, abs: Math.abs, max: Math.max, sign: Math.sign }
  };
  vm.runInNewContext(page.slice(start, end), context);
  context.initialiserMotsMeles();
  const grid = elements['word-grid'].children;
  const words = Array.from(vm.runInNewContext('themesMotsMelesActifs[themeMotsMeles].mots', context));
  assert.ok(words.includes('GARDEN'));
  function findWord(word) {
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        const er = r + dr * (word.length - 1), ec = c + dc * (word.length - 1);
        if (er < 0 || er >= 8 || ec < 0 || ec >= 8) continue;
        if ([...word].every((letter, i) => grid[(r + dr * i) * 8 + c + dc * i].textContent === letter)) {
          return [r * 8 + c, er * 8 + ec];
        }
      }
    }
    return null;
  }
  for (const word of words) assert.ok(findWord(word), `${word} must be in the grid`);
  const [first, last] = findWord('GARDEN');
  context.choisirLettreMot(first);
  context.choisirLettreMot(last);
  context.choisirLettreMot(0);
  context.indiceMotsMeles();
  const hinted = grid.findIndex(cell => cell.className.includes('hint'));
  const hintedWord = vm.runInNewContext('indiceMotMele.mot', context);
  assert.match(elements['word-hint'].textContent, new RegExp(`^Hint: ${hintedWord} starts at row`));
  assert.match(grid[hinted].attributes['aria-label'], /start of/);
  app.window.generationLiaisonSetLanguage('fr');
  context.traduireTextesJeux();
  assert.equal(elements['word-grid'].children, grid);
  assert.equal(elements['word-language'].textContent, 'Les mots de cette grille sont en anglais.');
  assert.match(grid[first].className, /found/);
  assert.match(grid[hinted].className, /hint/);
  assert.match(grid[hinted].attributes['aria-label'], new RegExp(`début de ${hintedWord}`));
  assert.match(elements['word-hint'].textContent, new RegExp(`^Indice : ${hintedWord} commence ligne`));
  assert.equal(grid[0].attributes['aria-pressed'], 'true');
  context.nouveauxMotsMeles();
  assert.equal(elements['word-language'].textContent, 'Les mots de cette grille sont en français.');
  assert.notEqual(elements['word-grid'].children, grid);
  assert.equal(elements['word-hint'].textContent, '');
});

test('English crosswords have valid crossings and retain answers when the language changes', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = page.indexOf("    let couleurJeu = 'Rouge';");
  const end = page.indexOf('    function annulerDicteeMessage()', start);
  const app = setup('en');
  const node = () => ({
    value: '', textContent: '', children: [], attributes: {}, handlers: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(name, handler) { this.handlers[name] = handler; },
    replaceChildren() { this.children = []; },
    append(child) { this.children.push(child); }
  });
  const elements = {};
  const context = {
    window: app.window,
    document: { getElementById: id => elements[id] ||= node(), createElement: node },
    Math: { random: () => 0, floor: Math.floor }
  };
  vm.runInNewContext(page.slice(start, end), context);
  const puzzles = vm.runInNewContext('grillesMotsCroisesEn', context);
  for (const puzzle of puzzles) {
    const positions = new Map();
    for (const word of puzzle.mots) {
      for (let i = 0; i < word.mot.length; i++) {
        const row = word.ligne + (word.direction === 'vertical' ? i : 0);
        const col = word.colonne + (word.direction === 'horizontal' ? i : 0);
        assert.ok(row >= 0 && row < 13 && col >= 0 && col < 13);
        const key = `${row},${col}`, previous = positions.get(key);
        if (previous) {
          assert.equal(previous.letter, word.mot[i]);
          assert.notEqual(previous.direction, word.direction);
        } else positions.set(key, { letter: word.mot[i], direction: word.direction });
      }
    }
    for (const word of puzzle.mots) {
      assert.ok([...word.mot].some((_, i) => {
        const row = word.ligne + (word.direction === 'vertical' ? i : 0);
        const col = word.colonne + (word.direction === 'horizontal' ? i : 0);
        return puzzle.mots.some(other => other !== word && [...other.mot].some((__, j) =>
          other.ligne + (other.direction === 'vertical' ? j : 0) === row &&
          other.colonne + (other.direction === 'horizontal' ? j : 0) === col));
      }));
    }
    context.nouveauxMotsCroises();
    const entries = vm.runInNewContext('casesMotsCroises', context);
    for (const entry of entries) entry.input.value = entry.lettre;
    context.verifierMotsCroises();
    assert.match(elements['crossword-status'].textContent, /Well done/);
  }
  const grid = elements['crossword-grid'].children;
  app.window.generationLiaisonSetLanguage('fr');
  context.traduireTextesJeux();
  assert.equal(elements['crossword-grid'].children, grid);
  assert.equal(elements['crossword-language'].textContent, 'Les mots de cette grille sont en anglais.');
  context.verifierMotsCroises();
  assert.match(elements['crossword-status'].textContent, /Bravo/);
  context.nouveauxMotsCroises();
  assert.equal(elements['crossword-language'].textContent, 'Les mots de cette grille sont en français.');
});

test('English administration announcements translate controls without changing the message', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = page.indexOf("    document.getElementById('admin-announcement-form').addEventListener");
  const end = page.indexOf('    function showLoginError', start);
  assert.ok(start >= 0 && end > start);
  const app = setup('en');
  const button = { disabled: false };
  const nodes = {
    'admin-announcement-form': { addEventListener(name, callback) { this.submit = callback; } },
    'admin-announcement-audience': { options: [{ text: 'All accounts' }], selectedIndex: 0, value: 'all' },
    'admin-announcement-title': { value: 'Bonjour' },
    'admin-announcement-message': { value: 'Message personnel' },
    'admin-announcement-status': { textContent: '' }
  };
  let request, confirmation;
  const context = {
    window: app.window, document: { getElementById: id => nodes[id] },
    confirm: text => { confirmation = text; return true; },
    adminRequest: async (url, options) => { request = { url, ...options }; return { recipients: 2 }; }
  };
  vm.runInNewContext(page.slice(start, end), context);
  await nodes['admin-announcement-form'].submit({
    preventDefault() {}, currentTarget: { querySelector: () => button }
  });
  assert.equal(confirmation, 'Send this notification to: All accounts?');
  assert.equal(request.body.title, 'Bonjour');
  assert.equal(request.body.message, 'Message personnel');
  assert.equal(nodes['admin-announcement-status'].textContent, 'Notification saved for 2 account(s).');
  assert.equal(button.disabled, false);
});

test('English linked-account form preserves the consent and temporary-password warnings', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
  const start = page.indexOf('    function createEstablishmentAccountForm(item)');
  const end = page.indexOf('    function establishmentTariff(count)', start);
  assert.ok(start >= 0 && end > start);
  const app = setup('en');
  const node = () => ({
    value: '', checked: false, children: [], handlers: {},
    append(...children) { children.forEach(child => { child.parentElement = this; }); this.children.push(...children); },
    setAttribute() {},
    addEventListener(name, callback) { this.handlers[name] = callback; },
    reset() {}
  });
  let request;
  const context = {
    window: app.window, document: { createElement: node },
    adminRequest: async (url, options) => { request = { url, ...options }; return { identifier: 'abc123' }; }
  };
  vm.runInNewContext(page.slice(start, end), context);
  const details = context.createEstablishmentAccountForm({ id: 'one', active: true, account_active: true });
  assert.match(details.children[1].textContent, /Anyone who knows that password can activate the account/);
  assert.match(details.children[1].textContent, /separate consent/);
  const form = details.children[2];
  assert.match(form.children[8].textContent, /agreement/);
  assert.equal(form.children[0].children[0].children[1].textContent, 'Care worker');
  const inputs = form.children.slice(0, 9).map(label => label.children[0]);
  [inputs[0].value, inputs[1].value, inputs[2].value, inputs[3].value, inputs[4].value, inputs[5].value, inputs[6].value, inputs[7].value] =
    ['senior', 'Camille', 'Exemple', '1940-05-01', '12B', '2', 'East', 'mot-provisoire-123'];
  inputs[8].checked = true;
  await form.handlers.submit({ preventDefault() {} });
  assert.equal(request.body.confirmed, true);
  assert.equal(request.body.password, 'mot-provisoire-123');
  assert.match(form.children[10].textContent, /abc123/);
  assert.doesNotMatch(form.children[10].textContent, /mot-provisoire/);
});

test('English facility journal preserves the consent choice and personal messages', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = page.indexOf('    async function chargerCarnetEtablissement(role, before');
  const end = page.indexOf("    for (const role of ['staff', 'aidant'])", start);
  assert.ok(start >= 0 && end > start);
  const app = setup('en');
  const node = () => ({
    value: '', textContent: '', children: [], dataset: {}, handlers: {},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    querySelector() { return null; },
    setAttribute() {},
    addEventListener(name, callback) { this.handlers[name] = callback; }
  });
  const nodes = {};
  const element = id => nodes[id] ||= node();
  let allowed = false, confirmation;
  const context = {
    window: app.window, document: { getElementById: element, createElement: node },
    connectedUser: { id: 'one', role: 'senior' }, activeSeniorProfileId: 'senior', careLoadId: 0,
    notificationPreferencesSession: { userId: 'one', role: 'senior', authorization: 'Bearer session' },
    SERVER_URL: '', URLSearchParams, Date, authHeaders: () => ({ Authorization: 'Bearer session' }),
    confirm: text => { confirmation = text; return false; },
    fetch: async url => url === '/api/care/consent'
      ? { establishment: { establishment_name: 'Maison du Parc', consented: allowed } }
      : { entries: [{ kind: 'message', author_name: 'Camille', created_at: '2026-01-01T00:00:00Z', content: 'Bonjour, tout va bien.' }] },
    readResponse: async response => response
  };
  vm.runInNewContext(page.slice(start, end), context);
  await context.chargerCarnetEtablissement('senior');
  assert.equal(element('care-senior-consent').children[0].textContent, 'Maison du Parc : sharing not allowed.');
  assert.equal(element('care-senior-status').textContent, 'The journal is not shared.');
  await element('care-senior-consent').children[1].handlers.click();
  assert.match(confirmation, /private exchanges between family and care staff/);
  allowed = true;
  await context.chargerCarnetEtablissement('senior');
  assert.equal(element('care-senior-consent').children[1].textContent, 'Withdraw this consent');
  assert.match(element('care-senior-entries').children[0].textContent, /Bonjour, tout va bien\.$/);
});

test('English wellbeing check-in sends the selected language without translating personal text', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = page.indexOf("    document.getElementById('wellbeing-checkin-form').addEventListener('submit'");
  const end = page.indexOf('    async function chargerAssistantConversation()', start);
  assert.ok(start >= 0 && end > start);
  const app = setup('en');
  const nodes = {
    'wellbeing-checkin-form': { addEventListener(name, callback) { this.submit = callback; } },
    'wellbeing-checkin-response': { value: 'Texte personnel.' },
    'wellbeing-checkin-submit': { disabled: false },
    'wellbeing-checkin-status': {},
    'wellbeing-share-confirmation': { checked: false }
  };
  let sent;
  const context = {
    window: app.window,
    document: { getElementById: id => nodes[id], querySelectorAll: () => [] },
    connectedUser: { id: 'alice', role: 'senior' },
    wellbeingLoadedDate: 'today', wellbeingLoadId: 1, currentWellbeingCheckin: null,
    humeurBienEtre: 'mal', humeursBienEtre: { mal: { message: 'Je ne me sens pas bien.' } },
    dateCheckinBienEtre: () => 'today',
    planningRequest: async (url, options) => { sent = options.body; return { checkin: {}, sharedWithCount: 0 }; },
    afficherCheckinBienEtre() {}
  };
  vm.runInNewContext(page.slice(start, end), context);
  await nodes['wellbeing-checkin-form'].submit({ preventDefault() {} });
  assert.equal(sent.language, 'en');
  assert.equal(sent.message, 'I do not feel well. Texte personnel.');
  assert.equal(nodes['wellbeing-checkin-status'].textContent, 'Your answer was saved. It was not shared.');
});

test('English wellbeing displays translate labels but preserve saved and shared personal text', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const node = () => ({
    children: [], append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; }
  });
  const elements = {
    'wellbeing-checkin-form': node(), 'wellbeing-checkin-result': node(),
    'wellbeing-safety-result': node(), 'aidant-wellbeing-shared': node()
  };
  let response = { checkins: [] };
  const context = {
    window: app.window, connectedUser: { role: 'aidant' }, wellbeingSafetyTimer: null,
    sharedCheckinsLoadId: 0, activeSeniorProfileId: 'one', authHeaders: () => ({}),
    document: { getElementById: id => elements[id] },
    makeTextElement: (tag, text) => ({ tag, textContent: text, setAttribute() {} }),
    afficherSuiviSecuriteBienEtre() {},
    planningRequest: async () => response
  };
  const showStart = page.indexOf('    function afficherCheckinBienEtre(checkin)');
  const showEnd = page.indexOf('    function afficherSuiviSecuriteBienEtre', showStart);
  const sharedStart = page.indexOf('    async function chargerCheckinsPartages()');
  const sharedEnd = page.indexOf("    document.getElementById('wellbeing-aidant-contacts').addEventListener", sharedStart);
  assert.ok(showStart >= 0 && showEnd > showStart && sharedStart >= 0 && sharedEnd > sharedStart);
  vm.runInNewContext(page.slice(showStart, showEnd) + page.slice(sharedStart, sharedEnd), context);
  context.afficherCheckinBienEtre({ response: 'Votre réponse', assistantReply: 'Votre réponse' });
  const rendered = elements['wellbeing-checkin-result'].children.map(child => child.textContent);
  assert.match(rendered[0], /automatically deleted after 30 days/);
  assert.deepEqual(rendered.slice(1), [
    'Your answer', 'Votre réponse', 'Indicative response from your AI assistant',
    'Lia can be wrong. This text is not a diagnosis or medical advice. If you have a health question, you could ask a healthcare professional.',
    'Votre réponse'
  ]);
  await context.chargerCheckinsPartages();
  assert.equal(elements['aidant-wellbeing-shared'].children[0].textContent, 'No wellbeing check-ins have been shared with you yet.');
  response = { checkins: [{ seniorName: 'Votre réponse', response: 'Votre réponse', createdAt: '2026-01-01T12:00:00Z' }] };
  context.document.createElement = node;
  await context.chargerCheckinsPartages();
  const shared = elements['aidant-wellbeing-shared'].children[0].children;
  assert.match(shared[0].textContent, /^Votre réponse · /);
  assert.equal(shared[1].textContent, 'Votre réponse');
  context.planningRequest = async () => { throw new Error(); };
  await context.chargerCheckinsPartages();
  assert.equal(elements['aidant-wellbeing-shared'].children[0].textContent, 'Unable to load shared wellbeing check-ins.');
});

test('switching wellbeing language preserves the safety timer, actions and personal text', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup();
  const node = () => ({
    children: [], attributes: {}, textContent: '', listeners: {},
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(name, callback) { this.listeners[name] = callback; },
    querySelectorAll() {
      return this.children.flatMap(child => [
        ...(Object.hasOwn(child.attributes || {}, 'data-wellbeing-translation') ? [child] : []),
        ...(child.querySelectorAll ? child.querySelectorAll() : [])
      ]);
    }
  });
  const elements = {
    'wellbeing-checkin-form': node(), 'wellbeing-checkin-result': node(),
    'wellbeing-safety-result': node()
  };
  let timers = 0;
  let cleared = 0;
  app.window.setTimeout = () => { timers++; return timers; };
  app.window.clearTimeout = () => { cleared++; };
  const context = {
    window: app.window, wellbeingSafetyTimer: null,
    document: { getElementById: id => elements[id], createElement: node },
    makeTextElement: (tag, text) => Object.assign(node(), { textContent: text }),
    enregistrerReponseSecurite() {}
  };
  const start = page.indexOf('    function afficherCheckinBienEtre(checkin)');
  const end = page.indexOf('    async function enregistrerReponseSecurite', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  app.window.addEventListener('generationliaisonlanguagechange', context.actualiserLangueBienEtre);
  context.afficherCheckinBienEtre({
    id: 'check-1', response: 'Votre réponse', assistantReply: 'Votre réponse',
    safetyConcern: true, safetyCheckStatus: 'awaiting_response'
  });
  const result = elements['wellbeing-checkin-result'].children;
  const safety = elements['wellbeing-safety-result'].children[0].children;
  const buttons = safety[2].children;
  const click = buttons[0].listeners.click;
  app.window.generationLiaisonSetLanguage('en');
  assert.equal(result[1].textContent, 'Your answer');
  assert.equal(result[2].textContent, 'Votre réponse');
  assert.equal(result[4].textContent, 'Lia can be wrong. This text is not a diagnosis or medical advice. If you have a health question, you could ask a healthcare professional.');
  assert.equal(result[5].textContent, 'Votre réponse');
  assert.equal(buttons[0].textContent, 'Yes, I am safe');
  assert.equal(buttons[0].listeners.click, click);
  assert.equal(timers, 1);
  assert.equal(cleared, 0);
  safety[1].textContent = 'Erreur de connexion';
  app.window.generationLiaisonSetLanguage('fr');
  assert.equal(safety[1].textContent, 'Erreur de connexion');
  assert.equal(buttons[0].textContent, 'Oui, je suis en sécurité');
  assert.equal(timers, 1);
  assert.equal(cleared, 0);
  context.afficherCheckinBienEtre({
    id: 'check-1', response: 'Votre réponse', assistantReply: 'Votre réponse',
    safetyConcern: true, safetyCheckStatus: 'no_response', safetyNotifiedAidants: 2
  });
  app.window.generationLiaisonSetLanguage('en');
  assert.match(elements['wellbeing-safety-result'].children[0].children[1].textContent, /2 caregiver/);
  context.afficherCheckinBienEtre({
    id: 'check-1', response: 'Votre réponse', assistantReply: 'Votre réponse',
    safetyConcern: true, safetyCheckStatus: 'emergency_confirmed', safetyNotifiedAidants: 2
  });
  const confirmed = elements['wellbeing-safety-result'].children[0].children[1];
  assert.match(confirmed.textContent, /selected number.*2 caregiver/);
  app.window.generationLiaisonSetLanguage('fr');
  assert.match(confirmed.textContent, /numéro choisi.*2 aidant/);
});

test('English safety inbox translates the known automatic alert but not personal messages', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const node = () => ({
    children: [], textContent: '',
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    addEventListener() {}
  });
  const elements = {};
  const element = id => elements[id] ||= node();
  const alert = 'Le senior n’a pas répondu à la question de sécurité après sa vérification de bien-être. Veuillez essayer de le joindre. L’application n’a pas appelé les secours et ne peut pas vérifier son état.';
  const translated = 'The senior did not answer the safety question after their wellbeing check-in. Please try to contact them. The app did not call emergency services and cannot verify their condition.';
  const context = {
    mettreAJourAccueilPersonnalise() {},
    window: app.window, connectedUser: { id: 'alice', role: 'aidant' }, inboxLoadId: 0,
    authHeaders: () => ({ Authorization: 'Bearer session' }),
    document: { getElementById: element, createElement: node },
    makeTextElement: (tag, text) => ({ tag, textContent: text }),
    formatDateTime: value => value,
    planningRequest: async path => path.endsWith('safety-alerts')
      ? { messages: [
        { id: 's1', seniorName: 'Votre réponse', body: alert, createdAt: '2026-01-03' },
        { id: 's2', seniorName: 'Marie', body: 'Message automatique non reconnu', createdAt: '2026-01-02' }
      ] }
      : { messages: [{ id: 'private', senderName: 'Alex', body: alert, createdAt: '2026-01-01' }] }
  };
  const start = page.indexOf('    function traduireMessageSecurite(body)');
  const end = page.indexOf('    async function chargerCorrespondants(role,', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  await context.chargerMessagesSecurite();
  const safety = element('safety-messages-aidant').children;
  assert.equal(safety[0].children[0].textContent, 'Automatic message for Votre réponse');
  assert.equal(safety[0].children[1].textContent, translated);
  assert.equal(safety[1].children[1].textContent, 'Message automatique non reconnu');
  await context.chargerBoiteReception('aidant');
  const inbox = element('aidant-today-inbox').children;
  assert.equal(inbox[0].children[1].textContent, translated);
  assert.equal(inbox[2].children[1].textContent, alert);
  const emergency = 'Marie a confirmé une demande d’appel au 112 à 26/11/2026 20:45:00. L’application ne peut pas vérifier que l’appel a été passé ou abouti.';
  assert.equal(context.traduireMessageSecurite(emergency),
    'Marie confirmed a request to call 112 at 26/11/2026 20:45:00 (Paris time). The app cannot verify that the call was placed or connected.');
  const clarified = emergency.replace('20:45:00.', '20:45:00 (heure de Paris).');
  assert.equal(context.traduireMessageSecurite(clarified),
    'Marie confirmed a request to call 112 at 26/11/2026 20:45:00 (Paris time). The app cannot verify that the call was placed or connected.');
  assert.match(context.traduireMessageSecurite(emergency.replace('Marie', '{number}')),
    /^\{number\} confirmed a request to call 112/);
  const unfamiliar = emergency.replace('112', '999');
  assert.equal(context.traduireMessageSecurite(unfamiliar), unfamiliar);
  app.window.generationLiaisonSetLanguage('fr');
  assert.equal(context.traduireMessageSecurite(emergency), clarified);
  assert.equal(context.traduireMessageSecurite(clarified), clarified);
  assert.match(page, /Certains messages automatiques de sécurité sont actuellement en français\./);
});

test('birthday notifications translate while preserving event names and unknown formats', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const start = page.indexOf('        function contenuNotification(notification)');
  const end = page.indexOf('        let pendingNotificationId', start);
  assert.ok(start >= 0 && end > start);
  const context = { window: app.window };
  vm.runInNewContext(`${page.slice(start, end)}\nglobalThis.renderContent = contenuNotification;`, context);

  const eventTitle = 'Alice $& : organizer';
  const notification = {
    type: 'birthday_reminder', title: 'Rappel d’anniversaire',
    message: `${eventTitle} : 75 ans aujourd’hui.`
  };
  const english = context.renderContent(notification);
  assert.equal(english.title, 'Birthday reminder');
  assert.equal(english.message, `${eventTitle} turns 75 today.`);

  app.window.generationLiaisonSetLanguage('fr');
  const french = context.renderContent(notification);
  assert.equal(french.title, notification.title);
  assert.equal(french.message, notification.message);

  const unknown = { ...notification, message: 'A new server-provided format.' };
  const unchanged = context.renderContent(unknown);
  assert.equal(unchanged.title, unknown.title);
  assert.equal(unchanged.message, unknown.message);
});

test('appointment reminders translate without altering personal titles or unknown formats', () => {
  const app = setup('en');
  const title = 'Consultation $& « suivie »';
  const notification = {
    type: 'agenda_reminder', title: 'Rappel de rendez-vous',
    message: `Votre rendez-vous « ${title} » approche.`
  };
  const english = app.window.generationLiaisonTranslateAgendaReminder(notification);
  assert.equal(english.title, 'Appointment reminder');
  assert.equal(english.message, `Your appointment “${title}” is approaching.`);
  const scheduled = { ...notification, message: `Votre rendez-vous « ${title} » est prévu le 28/03/2027 à 10:00 (heure de Paris).` };
  assert.equal(app.window.generationLiaisonTranslateAgendaReminder(scheduled).message,
    `Your appointment “${title}” is scheduled for 28/03/2027 at 10:00 (Paris time).`);
  const unknown = { ...notification, message: 'A new format' };
  assert.equal(app.window.generationLiaisonTranslateAgendaReminder(unknown).message, unknown.message);
  app.window.generationLiaisonSetLanguage('fr');
  assert.equal(app.window.generationLiaisonTranslateAgendaReminder(notification).message, notification.message);
});

test('visit change notifications translate without altering names or unknown messages', () => {
  const app = setup('en');
  const translate = app.window.generationLiaisonTranslateVisitNotice;
  const reassigned = {
    type: 'care_visit_changed', title: 'Rendez-vous réaffecté',
    message: 'La visite « Aide {person} $& » pour Alice {type} $& ne vous est plus affectée.'
  };
  assert.equal(translate(reassigned).title, 'Appointment reassigned');
  assert.equal(translate(reassigned).message, 'The “Aide {person} $&” visit for Alice {type} $& is no longer assigned to you.');
  const changed = {
    type: 'care_visit_changed', title: 'Rendez-vous modifié, en attente d’acceptation',
    message: 'La visite « Aide » pour Alice a été modifiée et attend l’accord de l’intervenant.'
  };
  assert.equal(translate(changed).title, 'Appointment changed, awaiting acceptance');
  assert.equal(translate(changed).message, 'The “Aide” visit for Alice has changed and is awaiting the professional’s acceptance.');
  assert.equal(translate({ ...changed, message: 'Autre format.' }).message, 'Autre format.');
  assert.equal(translate({ ...changed, type: 'other' }).message, changed.message);
  const ambiguous = { ...changed, message: 'La visite « Aide » pour Jean » pour Alice a été modifiée et attend l’accord de l’intervenant.' };
  assert.equal(translate(ambiguous).message, ambiguous.message);
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = page.indexOf('        function contenuNotification(notification)');
  const end = page.indexOf('        let pendingNotificationId', start);
  assert.ok(start >= 0 && end > start);
  const context = { window: app.window };
  vm.runInNewContext(`${page.slice(start, end)}\nglobalThis.renderContent = contenuNotification;`, context);
  assert.equal(context.renderContent(reassigned).message, translate(reassigned).message);
  app.window.generationLiaisonSetLanguage('fr');
  assert.equal(translate(reassigned).title, reassigned.title);
  assert.equal(translate(reassigned).message, reassigned.message);
});

test('English appointment invitations translate actions and read state without changing their content', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const rect = { top: 0, bottom: 100, left: 0, right: 100, width: 100, height: 100 };
  const node = tag => ({
    tag,
    children: [], textContent: '', isConnected: true, listeners: {}, dataset: {},
    classList: { contains: () => true, remove() {} },
    getBoundingClientRect: () => rect,
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    addEventListener(event, callback) { this.listeners[event] = callback; },
    querySelector(selector) {
      if (selector === 'small span') return this.children.find(child => child.tag === 'small')?.children[0];
      return this.children.find(child => child.tag === selector);
    }
  });
  const elements = {};
  const element = id => elements[id] ||= node();
  const timers = [];
  const requests = [];
  app.window.innerWidth = 100;
  app.window.innerHeight = 100;
  const context = {
    window: app.window, connectedUser: { id: 'alice', role: 'aidant' },
    notificationLoadId: 0, notificationCountLoadId: 0, notificationReadEntries: [],
    invitationResponsesPending: new Map(), authHeaders: () => ({ Authorization: 'Bearer session' }),
    document: { hidden: false, getElementById: element, createElement: node,
      querySelectorAll: selector => selector === '[data-visit-notice-title]'
        ? element('notifications-aidant').children.filter(card => card.dataset.visitNoticeTitle) : [] },
    setTimeout: (callback, delay) => { assert.equal(delay, 2000); timers.push(callback); return timers.length; },
    clearTimeout() {}, formatDateTime: () => 'date',
    makeTextElement: (tag, text) => Object.assign(node(tag), { textContent: text }),
    planningRequest: async (url, options) => {
      requests.push({ url, options });
      if (url === '/api/notifications') return {
        unreadCount: 2,
        notifications: [
          { id: 'invite', type: 'care_visit_invite', entityStatus: 'pending',
            title: 'Votre réponse', message: 'Votre réponse', read: false, createdAt: '2026-01-01' },
          { id: 'changed', type: 'care_visit_changed', title: 'Rendez-vous réaffecté',
            message: 'La visite « Aide » pour Alice ne vous est plus affectée.', read: false, createdAt: '2026-01-01' }
        ]
      };
      return {};
    },
    repondreInvitation() {}, showToast() {}
  };
  const start = page.indexOf('    function actualiserCompteurNotifications(count)');
  const end = page.indexOf('    function traduireMessageSecurite(body)', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  await context.chargerNotifications();
  const card = element('notifications-aidant').children[0];
  assert.equal(card.children[0].textContent, 'Votre réponse');
  assert.equal(card.children[1].textContent, 'Votre réponse');
  assert.equal(card.children[2].children[0].textContent, 'Unread');
  assert.equal(card.children[3].children[0].textContent, 'Accept the appointment');
  assert.equal(card.children[3].children[1].textContent, 'Reject');
  const changedCard = element('notifications-aidant').children[1];
  assert.equal(changedCard.children[0].textContent, 'Appointment reassigned');
  assert.equal(changedCard.children[1].textContent, 'The “Aide” visit for Alice is no longer assigned to you.');
  const languageStart = page.indexOf('    function actualiserLangueAvisVisites()');
  const languageEnd = page.indexOf('    async function demanderNotificationsAutomatiquement(user)', languageStart);
  vm.runInNewContext(page.slice(languageStart, languageEnd), context);
  app.window.generationLiaisonSetLanguage('fr');
  context.actualiserLangueAvisVisites();
  assert.equal(changedCard.children[0].textContent, 'Rendez-vous réaffecté');
  assert.equal(changedCard.children[1].textContent, 'La visite « Aide » pour Alice ne vous est plus affectée.');
  assert.equal(changedCard.children[2].children[0].textContent, 'Non lu');
  await timers[1]();
  assert.equal(changedCard.children[2].children[0].textContent, 'Lu');
  app.window.generationLiaisonSetLanguage('en');
  context.actualiserLangueAvisVisites();
  assert.equal(changedCard.children[0].textContent, 'Appointment reassigned');
  assert.equal(changedCard.children[2].children[0].textContent, 'Read');
  await timers[0]();
  assert.equal(card.children[2].children[0].textContent, 'Read');
  assert.ok(requests.some(item => item.url === '/api/notifications/invite' && item.options?.method === 'PATCH'));
});

test('English announcements preserve message content without adding read controls', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const node = () => ({
    children: [], style: {}, textContent: '', listeners: {},
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    addEventListener(event, callback) { this.listeners[event] = callback; }
  });
  const elements = {};
  const element = id => elements[id] ||= node();
  const item = { id: 'notice', title: 'Votre réponse', message: 'Votre réponse',
    type: 'establishment_announcement', read: false, createdAt: '2026-01-01', remainingMs: 60000, expiresAt: '2026-01-02' };
  element('admin-announcements').hidden = true;
  const context = {
    performance: { now: () => 0 }, setTimeout: () => 1, clearTimeout() {},
    window: app.window, connectedUser: { id: 'resident' }, announcementLoadId: 0,
    authHeaders: () => ({ Authorization: 'Bearer session' }),
    document: { getElementById: element, createElement: node },
    makeTextElement: (tag, text) => Object.assign(node(), { tag, textContent: text }),
    formatDateTime: value => value,
    seniorLinksRequest: async (url, options) => {
      if (options) item.read = true;
      return options ? { read: true } : { announcements: [item] };
    }
  };
  const start = page.indexOf('    async function chargerMessagesAdministration()');
  const end = page.indexOf('    async function chargerNotifications()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  await context.chargerMessagesAdministration();
  const card = element('admin-announcements-list').children[0];
  assert.equal(element('admin-announcements').hidden, false);
  assert.equal(card.children.length, 2);
  assert.equal(card.children[0].textContent, 'Votre réponse');
  assert.equal(card.children[1].textContent, 'Votre réponse');
});

test('calendar labels show Paris time and translate controls without altering event details', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const context = { window: app.window, Intl, Date };
  const start = page.indexOf('    function calendarEventLabel(');
  const end = page.indexOf('    function etapesIntervenant(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  const event = { scheduledAt: '2026-03-29T01:30:00Z', kind: 'visit',
    title: 'Visite', person: 'Votre réponse', status: 'pending', conflict: true };
  assert.equal(context.calendarEventLabel(event), '03:30 · Visit : Visite — Votre réponse (pending) ⚠ overlap');
  assert.equal(context.calendarEventLabel(event, 'America/New_York'), '21:30 · Visit : Visite — Votre réponse (pending) ⚠ overlap');
  const dateStart = page.indexOf('    function calendarEventDate(');
  vm.runInNewContext(page.slice(dateStart, start), context);
  assert.equal(context.calendarEventDate(event.scheduledAt), '2026-03-29');
  assert.equal(context.calendarEventDate(event.scheduledAt, 'America/New_York'), '2026-03-28');
  app.window.generationLiaisonSetLanguage('fr');
  assert.equal(context.calendarEventLabel(event), '03:30 · Visite : Visite — Votre réponse (en attente) ⚠ chevauchement');
  assert.match(page, /<label id="personal-event-date-label" for="personal-event-date-button">Date du rendez-vous à Paris<\/label>/);
  assert.match(page, /<label id="personal-event-time-label" for="personal-event-time">Heure de Paris<\/label>/);
  const instruction = 'Saisissez l’heure de Paris, même si vous vous trouvez dans un autre fuseau horaire.';
  assert.ok(page.includes(instruction));
  app.window.generationLiaisonSetLanguage('en');
  assert.equal(app.window.generationLiaisonTranslate(instruction), 'Enter the time in Paris, even if you are in a different time zone.');
});

test('English calendar translates dates, empty states and deletion confirmation', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const node = () => ({
    children: [], attrs: {}, dataset: {}, hidden: false, textContent: '', classList: { add() {}, contains() { return true; } }, listeners: {},
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    setAttribute(name, value) { this.attrs[name] = value; },
    removeAttribute(name) { delete this.attrs[name]; },
    addEventListener(event, callback) { this.listeners[event] = callback; }
  });
  const elements = {};
  const element = id => elements[id] ||= node();
  element('personal-event-datepicker').hidden = true;
  let confirmation;
  app.window.confirm = text => { confirmation = text; return false; };
  const context = {
    window: app.window, calendarDate: '2026-03-29', calendarView: 'day', calendarSessionRevision: 0, calendarPendingDeletions: new Map(), calendarUncertainDeletions: new Map(), uncertainPersonalEventDate: '', uncertainPersonalEventActive: false, uncertainBirthday: null,
    calendarEvents: [{ id: 'series', kind: 'personal', title: 'Votre réponse',
      scheduledAt: '2026-03-29T01:30:00Z', durationMinutes: 30, recurrence: 'weekly' }],
    connectedUser: { role: 'senior' },
    document: { getElementById: element, createElement: node, querySelectorAll: () => [] },
    stopReadAloud() {},
    createReadAloudButton: (text, ariaLabel) => ({ tag: 'button', textContent: text, ariaLabel }),
    makeTextElement: (tag, text, className) => ({ tag, textContent: text, className }),
    planningRequest() { throw new Error('Deletion was not confirmed'); },
    Intl, Date
  };
  const start = page.indexOf('    function dateInputValue(date)');
  const end = page.indexOf('    async function chargerPartagesAgenda(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  context.renderCalendar();
  assert.match(element('calendar-title').textContent, /^Schedule for Sunday, March 29, 2026$/);
  assert.equal(element('agenda-calendar-details').attrs['data-month'], '2');
  const details = element('calendar-selected-day').children;
  assert.match(details[0].textContent, /03:30.*Votre réponse/);
  const remove = details.find(item => item.textContent === 'Delete all appointments in this series');
  assert.ok(remove);
  assert.equal(remove.attrs['aria-label'], 'Delete all appointments in the series “Votre réponse”');
  await remove.listeners.click();
  assert.match(confirmation, /^Delete all appointments in this series\?.*Votre réponse/s);
  assert.match(confirmation, /Mar 29, 2026, 3:30 AM.*30 min/);
  context.calendarEvents = [];
  context.calendarView = 'week';
  context.renderCalendar();
  assert.equal(element('calendar-title').textContent, 'Week of March 23, 2026');
  assert.equal(element('calendar-grid').children[0].textContent, 'Mon.');
  assert.equal(element('calendar-grid').children[7].attrs['aria-label'], 'Monday, March 23, 2026');
  assert.equal(element('calendar-week-summary-content').children[0].textContent, 'No appointments this week.');
  assert.ok(element('calendar-selected-day').children.some(child => child.textContent === 'No appointments on this date.'));
  context.calendarView = 'month';
  context.renderCalendar();
  assert.equal(element('calendar-title').textContent, 'March 2026');
  context.calendarDate = '2026-04-01';
  context.renderCalendar();
  assert.equal(element('agenda-calendar-details').attrs['data-month'], '3');
  context.calendarDate = '2026-03-29';
  app.window.generationLiaisonSetLanguage('fr');
  context.actualiserLangueAgenda();
  assert.equal(element('calendar-title').textContent, 'Mars 2026');
  element('calendar-message').textContent = 'Chargement…';
  app.window.generationLiaisonSetLanguage('en');
  context.actualiserLangueAgenda();
  assert.equal(element('calendar-title').textContent, 'Mars 2026');
});

test('personal deletion confirms each event, guards rerenders and ignores stale responses', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  let currentFocus;
  const node = () => ({
    children: [], attrs: {}, dataset: {}, listeners: {}, textContent: '', hidden: false,
    classList: { add() {}, contains() { return true; } },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    setAttribute(name, value) { this.attrs[name] = value; },
    removeAttribute(name) { delete this.attrs[name]; },
    addEventListener(name, fn) { this.listeners[name] = fn; },
    focus() { currentFocus = this; }
  });
  const elements = {};
  const element = id => elements[id] ||= node();
  element('personal-event-datepicker').hidden = true;
  const requests = [];
  let confirmed = false;
  let question;
  let confirmations = 0;
  app.window.confirm = text => { confirmations++; question = text; return confirmed; };
  const context = {
    window: app.window, calendarDate: '2026-03-29', calendarView: 'day', calendarRevision: 0, calendarLoadId: 0,
    calendarSessionRevision: 0, calendarPendingDeletions: new Map(), calendarUncertainDeletions: new Map(), uncertainPersonalEventDate: '', uncertainPersonalEventActive: false, uncertainBirthday: null, connectedUser: { role: 'senior' },
    calendarEvents: [{ id: 'one', kind: 'personal', title: 'Meeting',
      scheduledAt: '2026-03-29T01:30:00Z', durationMinutes: 60, recurrence: 'none' }],
    document: {
      get activeElement() { return currentFocus; },
      getElementById: element, createElement: node,
      querySelectorAll: selector => selector.startsWith('#calendar-selected-day')
        ? element('calendar-selected-day').children.filter(child => child.dataset?.personalEventId) : []
    },
    stopReadAloud() {}, createReadAloudButton: () => node(),
    makeTextElement: (tag, text) => Object.assign(node(), { textContent: text }),
    planningRequest: () => new Promise((resolve, reject) => requests.push({ resolve, reject })),
    chargerCalendrier() { throw new Error('Unexpected refresh'); }, Intl, Date
  };
  const start = page.indexOf('    function dateInputValue(date)');
  const end = page.indexOf('    async function chargerPartagesAgenda(', start);
  vm.runInNewContext(page.slice(start, end) +
    page.slice(page.indexOf('    function definirMessageFormulaireAgenda('), page.indexOf('    function texteModificationGoogle(')), context);
  const getRemove = () => element('calendar-selected-day').children.find(child => child.dataset.personalEventId === 'one');
  context.renderCalendar();
  let remove = getRemove();
  await remove.listeners.click();
  assert.match(question, /^Delete this appointment\?.*Meeting/s);
  assert.equal(requests.length, 0);
  confirmed = true;
  context.calendarRevision++;
  const originalRemove = remove;
  remove.focus();
  const first = remove.listeners.click();
  assert.equal(currentFocus, element('calendar-title'));
  assert.equal(remove.disabled, true);
  context.renderCalendar();
  remove = getRemove();
  const refreshedRemove = remove;
  assert.equal(remove.disabled, true);
  await remove.listeners.click();
  assert.equal(requests.length, 1);
  const otherFocus = node();
  otherFocus.focus();
  requests[0].reject(new Error('Connection lost'));
  await first;
  assert.equal(context.calendarLoadId, 1);
  assert.equal(remove.disabled, false);
  assert.equal(currentFocus, otherFocus);
  assert.match(element('calendar-message').textContent, /Connection lost.*could not be confirmed.*Use Refresh/);
  app.window.generationLiaisonSetLanguage('fr');
  context.actualiserLangueAgenda();
  assert.match(element('calendar-message').textContent, /Connection lost.*pas pu être confirmé.*Actualiser/);
  const second = remove.listeners.click();
  requests[1].reject({});
  await second;
  assert.match(element('calendar-message').textContent, /pas pu être confirmé/);
  assert.doesNotMatch(element('calendar-message').textContent, /undefined/);
  const stale = remove.listeners.click();
  context.calendarRevision++;
  context.calendarSessionRevision++;
  element('calendar-message').textContent = 'new session';
  requests[2].reject(new Error('old'));
  await stale;
  assert.equal(element('calendar-message').textContent, 'new session');
  const confirmationsAfterOldRequest = confirmations;
  assert.equal(originalRemove.disabled, false);
  assert.equal(refreshedRemove.disabled, false);
  confirmed = false;
  await originalRemove.listeners.click();
  await refreshedRemove.listeners.click();
  assert.equal(requests.length, 3);
  assert.equal(confirmations, confirmationsAfterOldRequest);
  confirmed = true;
  context.renderCalendar();
  remove = getRemove();
  const staleSuccess = remove.listeners.click();
  context.calendarRevision++;
  context.calendarSessionRevision++;
  const current = { sessionRevision: context.calendarSessionRevision, buttons: new Set() };
  context.calendarPendingDeletions.set('one', current);
  requests[3].resolve({});
  await staleSuccess;
  assert.equal(context.calendarPendingDeletions.get('one'), current);
  assert.equal(element('calendar-message').textContent, 'new session');
  context.calendarPendingDeletions.delete('one');
  context.renderCalendar();
  const acrossContext = getRemove().listeners.click();
  context.calendarRevision++;
  context.renderCalendar();
  assert.equal(getRemove().disabled, true);
  requests.at(-1).reject(new Error('Lost after changing context'));
  await acrossContext;
  assert.equal(context.calendarUncertainDeletions.get('one'), context.calendarSessionRevision);
  context.renderCalendar();
  const oldAcknowledgement = element('calendar-selected-day').children.find(child => child.dataset.deletionAck === 'one');
  assert.ok(oldAcknowledgement);
  context.calendarSessionRevision++;
  context.calendarUncertainDeletions.set('one', context.calendarSessionRevision);
  oldAcknowledgement.listeners.click();
  assert.equal(context.calendarUncertainDeletions.get('one'), context.calendarSessionRevision);
  context.calendarEvents.push({ id: 'two', kind: 'personal', title: 'Other',
    scheduledAt: '2026-03-29T02:30:00Z', durationMinutes: 30, recurrence: 'none' });
  for (const response of [undefined, null, {}, { deleted: false }]) {
    context.calendarUncertainDeletions.clear();
    context.renderCalendar();
    const operation = getRemove().listeners.click();
    context.calendarRevision++;
    const other = element('calendar-selected-day').children.find(child => child.dataset?.personalEventId === 'two');
    other.focus();
    requests.at(-1).resolve(response);
    await operation;
    assert.equal(context.calendarUncertainDeletions.get('one'), context.calendarSessionRevision);
    const children = element('calendar-selected-day').children;
    const warning = children.find(child => child.id === 'calendar-deletion-warning-one');
    const ack = children.find(child => child.dataset?.deletionAck === 'one');
    assert.ok(warning && ack);
    assert.equal(ack.attrs['aria-describedby'], warning.id);
    assert.equal(getRemove().attrs['aria-describedby'], warning.id);
    assert.equal(currentFocus.dataset.personalEventId, 'two');
  }
  context.calendarUncertainDeletions.clear();
  context.renderCalendar();
  const outside = getRemove().listeners.click();
  context.calendarDate = '2026-03-30';
  context.renderCalendar();
  const outsideChildren = element('calendar-selected-day').children;
  requests.at(-1).reject(new Error('Lost outside selected date'));
  await outside;
  assert.equal(element('calendar-selected-day').children, outsideChildren);
  assert.equal(context.calendarUncertainDeletions.get('one'), context.calendarSessionRevision);
  context.calendarDate = '2026-03-29';
  context.renderCalendar();
  assert.ok(element('calendar-selected-day').children.some(child => child.dataset?.deletionAck === 'one'));
  const duringLoad = getRemove().listeners.click();
  const details = element('calendar-selected-day');
  details.replaceChildren();
  details.dataset.calendarLoading = '999';
  const loadId = context.calendarLoadId;
  element('calendar-message').textContent = 'Loading';
  requests.at(-1).reject(new Error('Lost during load'));
  await duringLoad;
  assert.equal(details.children.length, 0);
  assert.equal(context.calendarLoadId, loadId);
  assert.equal(element('calendar-message').textContent, 'Loading');
  assert.equal(context.calendarUncertainDeletions.get('one'), context.calendarSessionRevision);
  delete details.dataset.calendarLoading;
  context.renderCalendar();
  assert.ok(details.children.some(child => child.dataset?.deletionAck === 'one'));
  context.calendarView = 'week';
  const weekOperation = getRemove().listeners.click();
  context.renderCalendar();
  const day = element('calendar-grid').children
    .find(button => button?.dataset?.calendarDay === '2026-03-28');
  assert.ok(day);
  day.focus();
  requests.at(-1).reject(new Error('Lost in week'));
  await weekOperation;
  assert.equal(currentFocus.dataset.calendarDay, '2026-03-28');
  assert.notEqual(currentFocus, day);
  context.calendarUncertainDeletions.clear();
  context.renderCalendar();
  const missingEvent = getRemove().listeners.click();
  context.calendarEvents = context.calendarEvents.filter(event => event.id !== 'one');
  context.renderCalendar();
  const currentChildren = details.children;
  requests.at(-1).reject(new Error('Lost after event disappeared'));
  await missingEvent;
  assert.equal(details.children, currentChildren);
  assert.equal(context.calendarUncertainDeletions.get('one'), context.calendarSessionRevision);
});

test('formatted dates capitalize French weekdays and months without changing English or numeric dates', () => {
  const app = setup('fr');
  const format = app.window.generationLiaisonFormatDate;
  assert.equal(format(new Date('2027-01-10T12:00:00Z'), {
    timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
  }), 'Dimanche 10 Janvier 2027');
  const shortDate = format(new Date('2027-08-02T12:00:00Z'), {
    timeZone: 'UTC', weekday: 'short', month: 'short'
  });
  assert.match(shortDate, /Lun\./u);
  assert.match(shortDate, /Août/u);
  assert.equal(format(new Date('2027-01-10T12:00:00Z'), {
    timeZone: 'UTC', day: '2-digit', month: '2-digit', year: 'numeric'
  }), '10/01/2027');
  app.window.generationLiaisonSetLanguage('en');
  assert.equal(format(new Date('2027-01-10T12:00:00Z'), {
    timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
  }), 'Sunday, January 10, 2027');
});

test('personal agenda event entry shows the selected date only on the date button', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const form = page.slice(page.indexOf('<form id="personal-event-form">'), page.indexOf('</form>', page.indexOf('<form id="personal-event-form">')));
  assert.doesNotMatch(form, /personal-event-weekday|Saisissez l’heure de Paris|Durée en minutes/u);
  assert.match(form, /<input id="personal-event-duration" type="hidden" value="60">/u);
  assert.match(page, /#personal-event-date-button,\s*#personal-event-time\s*\{[^}]*border:\s*2px solid #33779d;[^}]*background:\s*#eaf4fb;/u);
  assert.equal((page.match(/:is\(#personal-event-datepicker, #birthday-datepicker, #agenda-calendar-details\)\[data-month="\d+"\]/gu) || []).length, 12);
  assert.match(page, /id="personal-event-datepicker" role="dialog"/u);
  const start = page.indexOf('    function actualiserJourRendezVousSaisi()');
  const end = page.indexOf('    function dateTimeInputValue(', start);
  assert.ok(start >= 0 && end > start);
  const fields = {
    'personal-event-date': { value: '2026-03-29' },
    'personal-event-time': { value: '09:00' },
    'personal-event-start': { value: '' },
    'personal-event-date-button': {
      textContent: '', attrs: {},
      setAttribute(name, value) { this.attrs[name] = value; },
      removeAttribute(name) { delete this.attrs[name]; }
    }
  };
  const context = {
    document: { getElementById: id => fields[id] },
    window: setup('fr').window,
    Intl,
    Date
  };
  vm.runInNewContext(page.slice(start, end), context);
  context.actualiserJourRendezVousSaisi();
  assert.match(fields['personal-event-date-button'].textContent, /Dimanche 29 Mars 2026/u);
  assert.match(fields['personal-event-date-button'].attrs['aria-label'], /Dimanche 29 Mars 2026/u);
  assert.equal(fields['personal-event-start'].value, '2026-03-29T09:00');

  context.window = setup('en').window;
  context.actualiserJourRendezVousSaisi();
  assert.match(fields['personal-event-date-button'].textContent, /Sunday, March 29, 2026/u);

  fields['personal-event-date'].value = '2026-02-31';
  context.actualiserJourRendezVousSaisi();
  assert.equal(fields['personal-event-date-button'].textContent, 'Choose a date');
  assert.equal(fields['personal-event-start'].value, '');
  assert.equal(fields['personal-event-date-button'].attrs['aria-label'], undefined);
});

test('personal agenda date picker applies each month color and saves its selected date', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = page.indexOf('    function dateInputValue(date)');
  const end = page.indexOf('    function dateTimeInputValue(', start);
  assert.ok(start >= 0 && end > start);
  let focused;
  const node = () => ({
    children: [], attrs: {}, listeners: {}, value: '', hidden: false, textContent: '',
    append(child) { this.children.push(child); },
    replaceChildren(...children) { this.children = children; },
    setAttribute(name, value) { this.attrs[name] = value; },
    removeAttribute(name) { delete this.attrs[name]; },
    addEventListener(name, callback) { this.listeners[name] = callback; },
    querySelector(selector) {
      return this.children.find(child => child.type === 'button' && (
        selector === 'button' ||
        (selector === 'button[aria-pressed="true"]' && child.attrs['aria-pressed'] === 'true') ||
        (selector === 'button[data-today="true"]' && child.attrs['data-today'] === 'true')
      )) || null;
    },
    focus() { focused = this; }
  });
  const elements = {};
  const element = id => elements[id] ||= node();
  element('personal-event-time').value = '10:00';
  element('personal-event-datepicker').hidden = false;
  const context = {
    window: setup('en').window,
    document: { getElementById: element, createElement: node },
    makeTextElement: (tag, text, className) => Object.assign(node(), { tag, textContent: text, className }),
    dateCheckinBienEtre: () => '2027-01-15',
    calendarEventDate: () => '2027-01-15',
    agendaTimeZone: () => 'Europe/Paris',
    personalPickerMonth: '2027-01', personalEventDraftRevision: 0,
    Intl,
    Date
  };
  vm.runInNewContext(page.slice(start, end), context);
  context.renderPersonalEventDatePicker();
  assert.equal(element('personal-event-datepicker').attrs['data-month'], '0');
  assert.equal(element('personal-event-picker-month').textContent, 'January 2027');
  const januaryDays = element('personal-event-picker-grid').children.filter(day => day.className === 'personal-event-picker-day');
  assert.equal(januaryDays.length, 31);

  context.naviguerMoisChoixRendezVous(1);
  assert.equal(element('personal-event-datepicker').attrs['data-month'], '1');
  assert.equal(element('personal-event-picker-month').textContent, 'February 2027');
  assert.equal(element('personal-event-picker-grid').children.filter(day => day.className === 'personal-event-picker-day').length, 28);
  context.naviguerMoisChoixRendezVous(-1);
  const day = element('personal-event-picker-grid').children.find(item => item.attrs['aria-label'] === 'Sunday, January 10, 2027');
  assert.ok(day);
  day.listeners.click();
  assert.equal(element('personal-event-date').value, '2027-01-10');
  assert.equal(element('personal-event-start').value, '2027-01-10T10:00');
  assert.equal(element('personal-event-date-button').textContent, 'Sunday, January 10, 2027');
  assert.match(element('personal-event-date-button').attrs['aria-label'], /Sunday, January 10, 2027/u);
  assert.equal(element('personal-event-datepicker').hidden, true);

  const listenerStart = page.indexOf("        document.getElementById('personal-event-date-button').addEventListener");
  const listenerEnd = page.indexOf("        document.getElementById('birthday-date').addEventListener", listenerStart);
  assert.ok(listenerStart >= 0 && listenerEnd > listenerStart);
  vm.runInNewContext(page.slice(listenerStart, listenerEnd), context);
  const open = () => element('personal-event-date-button').listeners.click();
  open();
  assert.equal(focused.textContent, '10');
  assert.equal(element('personal-event-date-button').attrs['aria-expanded'], 'true');
  element('personal-event-datepicker').listeners.keydown({ key: 'Escape' });
  assert.equal(focused, element('personal-event-date-button'));
  assert.equal(element('personal-event-datepicker').hidden, true);
  assert.equal(element('personal-event-date-button').attrs['aria-expanded'], 'false');

  element('personal-event-date').value = '';
  open();
  assert.equal(focused.textContent, '15');
  open();
  assert.equal(element('personal-event-datepicker').hidden, true);

  element('personal-event-date').value = '2027-02-31';
  open();
  assert.equal(focused.textContent, '1');
  assert.equal(element('personal-event-picker-month').textContent, 'February 2027');
});

test('birthday calendar handles leap days, past years and future dates', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = page.indexOf('    function actualiserJourAnniversaire()');
  const end = page.indexOf('    function dateTimeInputValue(', start);
  assert.ok(start >= 0 && end > start);
  const node = () => ({
    children: [], attrs: {}, listeners: {}, value: '', textContent: '', hidden: false,
    append(child) { this.children.push(child); },
    replaceChildren(...children) { this.children = children; },
    setAttribute(name, value) { this.attrs[name] = value; },
    addEventListener(name, callback) { this.listeners[name] = callback; },
    focus() { this.focused = true; }
  });
  const elements = {};
  const element = id => elements[id] ||= node();
  const summary = node();
  const context = {
    window: setup('fr').window,
    document: { getElementById: element, createElement: node, querySelector: () => summary },
    makeTextElement: (tag, text) => Object.assign(node(), { tag, textContent: text }),
    calendarEventDate: () => '2027-01-10',
    agendaTimeZone: () => 'Europe/Paris',
    birthdayPickerMonth: '2000-02',
    dateCheckinBienEtre: () => '2027-01-10',
    birthdayDraftRevision: 0,
    Date
  };
  vm.runInNewContext(page.slice(start, end), context);
  context.afficherCalendrierAnniversaire();
  assert.equal(element('birthday-datepicker').attrs['data-month'], '1');
  const days = () => element('birthday-picker-grid').children.filter(day => day.className === 'personal-event-picker-day');
  assert.equal(days().length, 29);
  days()[28].listeners.click();
  assert.equal(context.birthdayDraftRevision, 1);
  assert.equal(element('birthday-date').value, '2000-02-29');
  assert.match(element('birthday-weekday').textContent, /Mardi 29 Février 2000/u);
  assert.equal(element('birthday-calendar-details').open, false);
  assert.equal(summary.focused, true);
  context.birthdayPickerMonth = '1900-02';
  context.afficherCalendrierAnniversaire();
  assert.equal(days().length, 28);
  context.birthdayPickerMonth = '2027-01';
  context.afficherCalendrierAnniversaire();
  assert.equal(days()[9].disabled, false);
  assert.equal(days()[10].disabled, true);
  context.birthdayPickerMonth = '0001-01';
  context.afficherCalendrierAnniversaire();
  context.naviguerMoisAnniversaire(-1);
  assert.equal(context.birthdayPickerMonth, '0001-01');

  const dateStart = page.indexOf('    function calendarEventDate(');
  const dateEnd = page.indexOf('    function calendarEventLabel(', dateStart);
  assert.ok(dateStart >= 0 && dateEnd > dateStart);
  vm.runInNewContext(page.slice(dateStart, dateEnd), context);
  const instant = '2027-01-01T10:00:00Z';
  context.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : [instant])); }
  };
  let zone = 'Pacific/Kiritimati';
  context.agendaTimeZone = () => zone;
  context.birthdayPickerMonth = '2027-01';
  context.afficherCalendrierAnniversaire();
  assert.equal(days()[1].disabled, false);
  assert.equal(days()[1].attrs['data-today'], 'true');
  zone = 'America/Los_Angeles';
  context.afficherCalendrierAnniversaire();
  assert.equal(days()[1].disabled, true);
  assert.equal(days()[0].attrs['data-today'], 'true');
});

test('birthday occurrence uses the Paris calendar year and clamps leap days', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const extract = (start, end) => page.slice(page.indexOf(start), page.indexOf(end, page.indexOf(start)));
  const context = { Intl, Date };
  vm.runInNewContext(
    extract('    function dateSortieValide(', '    function effacerPropositionSortie(') +
    extract('    function calendarEventDate(', '    function calendarEventLabel(') +
    extract('    function occurrenceAnniversaireCetteAnnee(', '    function afficherErreurFormulaireAgenda('),
    context
  );
  assert.equal(context.occurrenceAnniversaireCetteAnnee('2000-02-29', new Date('2027-12-31T23:30:00Z')), '2028-02-29');
  assert.equal(context.occurrenceAnniversaireCetteAnnee('2000-02-29', new Date('2028-12-31T23:30:00Z')), '2029-02-28');
  assert.equal(context.occurrenceAnniversaireCetteAnnee('2000-06-15', new Date('2029-01-01T10:00:00Z')), '2029-06-15');
  assert.equal(context.occurrenceAnniversaireCetteAnnee('2001-02-29'), '');
});

test('English calendar loading and fallback error do not show stale appointments', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const elements = {};
  const element = id => elements[id] ||= {
    hidden: false, textContent: '', dataset: {}, children: ['previous appointment'],
    classList: { contains: () => true },
    removeAttribute() {},
    replaceChildren() { this.children = []; }
  };
  element('personal-event-datepicker').hidden = true;
  const requests = [];
  const context = {
    window: app.window, connectedUser: { id: 'senior' }, calendarDate: '2026-03-29',
    personalPickerMonth: '', uncertainPersonalEventDate: '', uncertainPersonalEventActive: false, uncertainBirthday: null,
    calendarView: 'week', calendarLoadId: 0, calendarEvents: [{ scheduledAt: '2026-03-29T10:00:00Z' }],
    document: {
      getElementById: element,
      querySelectorAll: selector => selector.startsWith('#screen-agenda')
        ? Object.values(elements).filter(item => item.dataset.agendaFormTranslation)
        : []
    },
    renderCalendar() { throw new Error('The calendar must remain empty during loading or on failure'); },
    planningRequest: () => new Promise((resolve, reject) => requests.push({ resolve, reject })), Date
  };
  const extract = (start, end) => {
    const from = page.indexOf(start);
    const to = page.indexOf(end, from);
    assert.ok(from >= 0 && to > from);
    return page.slice(from, to);
  };
  vm.runInNewContext(
    extract('    function dateInputValue(date)', '    function dateTimeInputValue(date)') +
    extract('    function calendarBounds()', '    function calendarEventDate(') +
    extract('    function actualiserLangueAgenda()', '    async function chargerPartagesAgenda(') +
    extract('    async function chargerCalendrier()', '    async function chargerModificationsGoogle()'), context
  );
  const loading = context.chargerCalendrier();
  assert.equal(element('calendar-selected-day').dataset.calendarLoading, '1');
  assert.equal(element('calendar-message').textContent, 'Loading the calendar…');
  assert.equal(element('calendar-week-summary').hidden, true);
  assert.deepEqual(element('calendar-week-summary-content').children, []);
  app.window.generationLiaisonSetLanguage('fr');
  context.actualiserLangueAgenda();
  assert.equal(element('calendar-message').textContent, 'Chargement de l’agenda…');
  requests[0].reject(new Error());
  await loading;
  assert.equal(element('calendar-selected-day').dataset.calendarLoading, undefined);
  assert.equal(element('calendar-message').textContent, 'Impossible de charger l’agenda.');
  app.window.generationLiaisonSetLanguage('en');
  context.actualiserLangueAgenda();
  assert.equal(element('calendar-message').textContent, 'Unable to load the calendar.');
  const secondLoad = context.chargerCalendrier();
  const thirdLoad = context.chargerCalendrier();
  assert.equal(element('calendar-selected-day').dataset.calendarLoading, '3');
  requests[1].reject(new Error('Old request'));
  await secondLoad;
  assert.equal(element('calendar-selected-day').dataset.calendarLoading, '3');
  requests[2].reject(new Error('Votre réponse'));
  await thirdLoad;
  assert.equal(element('calendar-selected-day').dataset.calendarLoading, undefined);
  app.window.generationLiaisonSetLanguage('fr');
  context.actualiserLangueAgenda();
  assert.equal(element('calendar-message').textContent, 'Votre réponse');
  app.window.generationLiaisonSetLanguage('en');
  let renders = 0;
  context.renderCalendar = () => { renders++; };
  for (const result of [null, {}, { events: null }, { events: {} }, { events: [null] },
    { events: [{}] }, { events: [{ scheduledAt: null }] }, { events: [{ scheduledAt: '' }] },
    { events: [{ scheduledAt: 'invalid' }] },
    { events: [{ scheduledAt: '2026-03-29T10:00:00Z' }, { scheduledAt: 'invalid' }] }]) {
    const invalidLoad = context.chargerCalendrier();
    requests.at(-1).resolve(result);
    await invalidLoad;
    assert.equal(element('calendar-message').textContent, 'Unable to load the calendar.');
    assert.equal(element('calendar-selected-day').dataset.calendarLoading, undefined);
    assert.equal(element('calendar-selected-day').children.length, 0);
    assert.equal(context.calendarEvents.length, 0);
    assert.equal(renders, 0);
  }
  for (const events of [[], [{ scheduledAt: '2026-03-29T10:00:00Z' }]]) {
    const validLoad = context.chargerCalendrier();
    requests.at(-1).resolve({ events });
    await validLoad;
    assert.equal(element('calendar-message').textContent, '');
    assert.equal(context.calendarEvents, events);
    assert.equal(element('calendar-selected-day').dataset.calendarLoading, undefined);
  }
  assert.equal(renders, 2);
  const staleLoad = context.chargerCalendrier();
  const currentLoad = context.chargerCalendrier();
  const latestId = element('calendar-selected-day').dataset.calendarLoading;
  requests.at(-2).resolve({ events: [null] });
  await staleLoad;
  assert.equal(element('calendar-selected-day').dataset.calendarLoading, latestId);
  assert.equal(element('calendar-message').textContent, 'Loading the calendar…');
  requests.at(-1).resolve({ events: [] });
  await currentLoad;
  assert.equal(element('calendar-message').textContent, '');
  assert.equal(renders, 3);
});

test('professional planning uses the Paris date and time when the browser is on a different day', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const instant = '2026-03-29T00:30:00Z';
  class BrowserDate extends Date {
    constructor(...args) { super(...(args.length ? args : [instant])); }
    getFullYear() { return this.getTime() === Date.parse(instant) ? 2026 : super.getFullYear(); }
    getMonth() { return this.getTime() === Date.parse(instant) ? 2 : super.getMonth(); }
    getDate() { return this.getTime() === Date.parse(instant) ? 28 : super.getDate(); }
  }
  const elements = {};
  const element = id => elements[id] ||= {
    value: '', textContent: '', children: [], listeners: {}, dataset: {},
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    querySelectorAll() { return []; }, querySelector() { return null; },
    addEventListener(type, handler) { this.listeners[type] = handler; }
  };
  const urls = [];
  const context = {
    window: app.window, document: {
      getElementById: element,
      createElement: () => ({
        children: [], dataset: {}, classList: { add() {} },
        append(...items) { this.children.push(...items); },
        addEventListener() {}, setAttribute() {}
      })
    },
    Date: BrowserDate, Intl, connectedUser: { id: 'professional', role: 'pro' },
    planningLoadId: 0, servicePlanningLoadId: 0,
    planningRequest: async url => { urls.push(url); return url.includes('/today?') ? { visits: [] } : { bookings: [] }; },
    makeTextElement: (tag, text) => ({ tag, textContent: text }),
    afficherJournalIntervenant() {}
  };
  const extract = (start, end) => {
    const from = page.indexOf(start);
    const to = page.indexOf(end, from);
    assert.ok(from >= 0 && to > from);
    return page.slice(from, to);
  };
  vm.runInNewContext(
    extract('    const serviceLabels = {', '    function showToast(') +
    extract('    function dateCheckinBienEtre()', '    let dateRecetteAffichee') +
    extract('    function formatDateTime(', '    function dateTimeInputValue(') +
    extract('    function updatePlanningDateTitle()', '    function progressArray(') +
    extract('    async function chargerPlanningPro()', '    function serviceBookingStatus(') +
    extract("        document.getElementById('planning-today').addEventListener", "        document.getElementById('planning-date').addEventListener"), context
  );
  assert.equal(context.dateInputValue(new BrowserDate()), '2026-03-28');
  assert.equal(context.dateCheckinBienEtre(), '2026-03-29');
  await context.chargerPlanningPro();
  await context.chargerPlanningServices();
  assert.equal(element('planning-date').value, '2026-03-29');
  assert.equal(element('schedule-day-title').textContent, 'Today’s visits');
  assert.deepEqual(urls, ['/api/planning/today?date=2026-03-29', '/api/planning/services/bookings?date=2026-03-29']);
  assert.match(context.formatDateTime(instant, 'Europe/Paris'), /01:30 AM/);
  context.planningRequest = async url => url.includes('/today?')
    ? { visits: [{ recipient: { name: 'Votre réponse' }, scheduledAt: instant, status: 'completed',
      visitType: 'Visit', durationMinutes: 30, progress: [] }] }
    : { bookings: [{ recipient: { name: 'Votre réponse' }, scheduledAt: instant, status: 'completed', partnerName: 'Partner' }] };
  context.ajouterDistanceAuRendezVous = () => {};
  context.progressArray = () => [];
  context.nextVisitStage = () => null;
  context.renderVisitProgress = () => {};
  context.serviceLabels = {};
  context.serviceBookingStatus = () => 'Completed';
  await context.chargerPlanningPro();
  await context.chargerPlanningServices();
  for (const id of ['pro-planning', 'pro-service-planning']) {
    const heading = element(id).children[0].children[0];
    assert.match(heading.children[0].textContent, /Votre réponse/);
    assert.match(heading.children[1].textContent, /01:30 AM/);
  }
  assert.match(element('pro-planning').children[0].children[0].children[0].textContent, /^Visit 1 ·/);
  element('planning-date').value = '2026-03-28';
  element('planning-today').listeners.click();
  assert.equal(element('planning-date').value, '2026-03-29');
  assert.match(page, /Les dates et heures des rendez-vous du planning sont indiquées à l’heure de Paris\./);
  assert.equal(app.window.generationLiaisonTranslate('Les dates et heures des rendez-vous du planning sont indiquées à l’heure de Paris.'),
    'Appointment dates and times in the schedule are shown in Paris time.');
});

test('service booking minimum is expressed in Paris time', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = page.indexOf('    function dateTimeInputValue(date)');
  const end = page.indexOf('    function definirVueCalendrier', start);
  assert.ok(start >= 0 && end > start);
  const context = {};
  vm.runInNewContext(page.slice(start, end), context);
  assert.equal(context.dateTimeInputValue(new Date('2028-01-15T09:00:00Z')), '2028-01-15T10:00');
  assert.equal(context.dateTimeInputValue(new Date('2028-07-15T08:00:00Z')), '2028-07-15T10:00');
});

test('families can submit one verified rating only after a service booking is completed', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = page.indexOf('    async function chargerServicesFamiliaux(role)');
  const end = page.indexOf('    function afficherPartenairesServices(partners)', start);
  assert.ok(start >= 0 && end > start);
  const makeElement = tag => ({
    tag, children: [], listeners: {}, attributes: {}, value: '', textContent: '',
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    addEventListener(type, handler) { this.listeners[type] = handler; },
    setAttribute(name, value) { this.attributes[name] = value; }
  });
  const container = makeElement('container');
  const elements = { 'senior-service-area': container };
  let familyRating = null;
  const requests = [];
  const displayTimeZones = [];
  const context = {
    connectedUser: { id: 'senior-account', role: 'senior' },
    serviceFamilyLoadIds: { senior: 0, aidant: 0 },
    document: {
      getElementById: id => elements[id] || (elements[id] = makeElement(id)),
      createElement: makeElement
    },
    window: {
      generationLiaisonTranslate: text => text,
      generationLiaisonTranslateError: message => message
    },
    makeTextElement: (tag, textContent, className = '') => Object.assign(makeElement(tag), { textContent, className }),
    serviceLabel: () => 'Coiffure',
    serviceBookingStatus: () => 'Terminé',
    formatDateTime: (value, timeZone) => { displayTimeZones.push(timeZone); return 'Demain'; },
    dateTimeInputValue: () => '2026-12-03T12:00',
    showToast: () => {},
    planningRequest: async (url, options = {}) => {
      requests.push({ url, options });
      if (url === '/api/planning/services/catalog') {
        return { partners: [{
          id: 'partner-id', displayName: 'Partenaire', serviceType: 'hairdresser',
          organizationName: 'Equipe', recipientName: 'Senior', ratingAverage: 4.5, ratingCount: 2
        }] };
      }
      if (url === '/api/planning/services/bookings') {
        if (options.method === 'POST') return { status: 'requested' };
        return { bookings: [{
          id: 'completed-booking', partnerName: 'Partenaire', serviceType: 'hairdresser',
          scheduledAt: '2026-12-03T12:00:00Z', status: 'completed', familyRating
        }] };
      }
      if (url.endsWith('/review')) {
        familyRating = options.body.rating;
        return { rating: familyRating, verified: true };
      }
      throw new Error(`Unexpected request: ${url}`);
    }
  };
  vm.runInNewContext(page.slice(start, end), context);
  await context.chargerServicesFamiliaux('senior');
  assert.ok(displayTimeZones.includes('Europe/Paris'));
  const allElements = root => [root, ...root.children.flatMap(allElements)];
  const rendered = allElements(container);
  assert.ok(rendered.some(node => node.textContent === 'Note moyenne : 4.5/5 · 2 avis vérifiés'));
  const appointment = rendered.find(node => node.attributes['aria-label'] === 'Date et heure de Paris');
  assert.ok(appointment);
  appointment.value = '2028-07-15T10:00';
  const bookingForm = rendered.find(node => node.tag === 'form' &&
    allElements(node).includes(appointment));
  await bookingForm.listeners.submit({ preventDefault() {} });
  const bookingRequest = requests.find(request => request.url === '/api/planning/services/bookings' &&
    request.options.method === 'POST');
  assert.equal(bookingRequest.options.body.scheduledAt, '2028-07-15T10:00');
  const updated = allElements(container);
  const reviewForm = updated.find(node => node.tag === 'form' &&
    node.children.some(child => child.tag === 'select' && child.attributes['aria-label'] === 'Votre note de 1 à 5'));
  assert.ok(reviewForm, 'a completed, unrated booking gets a family rating form');
  const ratingSelect = reviewForm.children.find(child => child.tag === 'select');
  ratingSelect.value = '4';
  await reviewForm.listeners.submit({ preventDefault() {} });
  const submit = requests.find(request => request.url.endsWith('/review'));
  assert.equal(submit.url, '/api/planning/services/bookings/completed-booking/review');
  assert.equal(submit.options.body.rating, 4);
  assert.equal(familyRating, 4);
  assert.ok(allElements(container).some(node => node.textContent === 'Note vérifiée de la famille : 4/5'));
});

test('service rating privacy disclosures have English translations', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  assert.match(translate('Pour les avis sur les services : note de 1 à 5, réservation concernée, profil senior et compte auteur ; aucun commentaire n’est demandé ;'), /For service ratings/);
  assert.match(translate('Permettre au senior et à ses aidants associés d’évaluer une prestation après que le partenaire l’a marquée comme terminée. La note est liée à une réservation réelle ; le catalogue ne présente aux familles autorisées que la moyenne et le nombre d’avis, sans nom ni commentaire ;'), /Allow the senior/);
  assert.match(translate('Permettre aux seniors et à leurs aidants associés ainsi qu’aux soignants inscrits de proposer des rendez-vous. Chaque proposition attend la validation de l’autre participant et bloque provisoirement le créneau pendant 15 minutes. Un soignant ne peut proposer un rendez-vous qu’à un senior ayant déjà eu avec lui un rendez-vous confirmé. Le senior et ses aidants actifs associés peuvent recevoir une notification de la proposition. Le senior peut enregistrer sa ville et son adresse dans ses réglages : la ville est communiquée au professionnel concerné avec la demande ; l’adresse complète ne lui est communiquée que pour un rendez-vous confirmé et si le senior a expressément autorisé ce partage. Le senior peut retirer cet accord, ce qui empêche les consultations ultérieures de l’adresse dans l’application. Les fiches de professionnels externes issues d’annuaires publics ne permettent pas de réserver ;'), /full address is shared only for a confirmed appointment/);
  assert.match(translate('Les notes de service sont supprimées avec la réservation, le profil senior ou le compte qui les a déposées ; leur moyenne et leur nombre sont recalculés à partir des notes restantes.'), /Service ratings are deleted/);
});

test('professional planning reset clears personal data and rejects old service results', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const elements = {};
  const element = id => elements[id] ||= {
    value: 'Private information', textContent: 'Private information', children: ['Private information'],
    replaceChildren(...items) { this.children = items; },
    reset() { this.resetCount = (this.resetCount || 0) + 1; },
    querySelector() { return this.submit ||= { disabled: true }; }
  };
  let resolveRequest;
  const context = {
    connectedUser: { id: 'alice', role: 'pro' }, planningLoadId: 0, servicePlanningLoadId: 0,
    window: { generationLiaisonTranslate: value => value },
    recipientLocationRevision: 0, professionalLocationRevision: 0, professionalSessionRevision: 0,
    communeSearches: { professional: {} },
    recipientHomeCoordinates: { latitude: 48, longitude: 2 }, professionalHomeCoordinates: { latitude: 48, longitude: 2 },
    planningState: { members: ['Private information'], recipients: ['Private information'], servicePartners: [] },
    document: { getElementById: element },
    planningRequest: () => new Promise(resolve => { resolveRequest = resolve; })
  };
  const start = page.indexOf('    function reinitialiserPlanningProfessionnel()');
  const end = page.indexOf('    function serviceBookingStatus(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  const loading = context.chargerPlanningServices();
  context.reinitialiserPlanningProfessionnel();
  context.connectedUser = { id: 'alice', role: 'pro' };
  resolveRequest({ bookings: [{ recipient: { name: 'Previous session' } }] });
  await loading;
  assert.deepEqual(element('pro-service-planning').children, []);
  assert.deepEqual(element('pro-planning').children, []);
  assert.deepEqual(element('coordinator-visit-history').children, []);
  assert.deepEqual(element('contact-recipient').children, []);
  assert.equal(element('contact-form').resetCount, 1);
  assert.equal(context.recipientHomeCoordinates, null);
  assert.equal(context.professionalHomeCoordinates, null);
  assert.equal(element('professional-location-form').submit.disabled, false);
  assert.equal(context.planningState.members.length, 0);
});

test('API errors retain their status so expired sessions are distinguished from network failures', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = page.indexOf('    async function readResponse(response)');
  const end = page.indexOf('    async function planningRequest(', start);
  assert.ok(start >= 0 && end > start);
  const context = {};
  vm.runInNewContext(page.slice(start, end), context);
  await assert.rejects(context.readResponse({
    ok: false, status: 401, json: async () => ({ error: 'Session expirée' })
  }), error => error.message === 'Session expirée' && error.status === 401);
});

test('appointment requests retain HTTP status and report only dispatched requests', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = page.indexOf('    async function readResponse(response)');
  const end = page.indexOf('    let centresInteret =', start);
  let dispatches = 0;
  const context = {
    SERVER_URL: '', authHeaders: () => ({}),
    fetch: async () => ({ status: 400, ok: false, json: async () => { throw new Error('Invalid response'); } })
  };
  vm.runInNewContext(page.slice(start, end), context);
  await assert.rejects(context.planningRequest('/api/agenda/events', {
    method: 'POST', body: {}, onSent: () => { dispatches++; }
  }), error => error.message === 'Invalid response' && error.status === 400);
  assert.equal(dispatches, 1);
  context.authHeaders = () => { throw new Error('No session'); };
  await assert.rejects(context.planningRequest('/api/agenda/events', {
    method: 'POST', body: {}, onSent: () => { dispatches++; }
  }), /No session/);
  assert.equal(dispatches, 1);
});

test('professional visit drafts survive refresh and are removed if the visit is no longer available', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const makeElement = tag => ({
    tag, children: [], dataset: {}, value: '', checked: false, disabled: false,
    className: '', classList: { add() {} },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    setAttribute() {}, addEventListener() {},
    querySelectorAll(selector) {
      const matches = node => selector === '.visit-card[data-visit-id]' &&
        node.className === 'visit-card' && node.dataset.visitId;
      const descendants = node => (node.children || []).flatMap(child =>
        [ ...(matches(child) ? [child] : []), ...descendants(child) ]);
      return descendants(this);
    },
    querySelector(selector) {
      const matches = node => selector === '.visit-card' ? node.className === 'visit-card'
        : selector === '.visit-progress' ? node.className === 'visit-progress'
        : selector === '.visit-notes-panel' ? node.className === 'visit-notes-panel'
        : selector === 'textarea' ? node.tag === 'textarea'
        : selector === 'button' ? node.tag === 'button'
        : selector === 'input[type="checkbox"]' ? node.tag === 'input' && node.type === 'checkbox'
        : false;
      const find = node => (node.children || []).map(child => matches(child) ? child : find(child)).find(Boolean);
      return find(this) || null;
    }
  });
  const elements = {};
  const element = id => elements[id] ||= makeElement('div');
  element('planning-date').value = '2030-01-15';
  const toasts = [];
  const visit = { id: 'visit', recipient: { name: 'Personne' }, scheduledAt: 'date',
    visitType: 'Visite', durationMinutes: 30, progress: [] };
  let visits = [visit];
  let failure = null;
  const context = {
    connectedUser: { id: 'professional', role: 'pro' }, planningLoadId: 0,
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: (message, fallback) => message || fallback },
    document: { getElementById: element, createElement: makeElement, createTextNode: text => ({ text }) },
    planningRequest: async () => { if (failure) throw failure; return { visits }; },
    updatePlanningDateTitle() {}, afficherJournalIntervenant() {}, ajouterDistanceAuRendezVous() {},
    makeTextElement: (tag, text) => Object.assign(makeElement(tag), { textContent: text }),
    formatDateTime: value => value, progressArray: value => value, renderVisitProgress() {},
    nextVisitStage: progress => progress.length ? 'started' : 'arrived',
    stageLabel: stage => stage, showToast: (...args) => toasts.push(args)
  };
  const start = page.indexOf('    async function chargerPlanningPro()');
  const end = page.indexOf('    async function chargerPlanningServices()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  await context.chargerPlanningPro();
  const container = element('pro-planning');
  const controls = container.querySelector('.visit-progress');
  controls.querySelector('textarea').value = 'Note en cours';
  const panel = makeElement('section');
  panel.className = 'visit-notes-panel';
  const transmission = makeElement('textarea');
  transmission.value = 'Transmission en cours';
  panel.append(transmission);
  container.children[0].append(panel);
  await context.chargerPlanningPro();
  assert.equal(container.querySelector('.visit-progress'), controls);
  assert.equal(container.querySelector('.visit-notes-panel'), panel);
  assert.equal(transmission.value, 'Transmission en cours');
  visits = [{ ...visit, progress: ['arrived'] }];
  await context.chargerPlanningPro();
  const updatedControls = container.querySelector('.visit-progress');
  assert.notEqual(updatedControls, controls);
  assert.equal(container.querySelector('.visit-notes-panel'), panel);
  assert.match(toasts.at(-1)[0], /étape n’est plus disponible/);
  updatedControls.querySelector('textarea').value = 'Autre note';
  failure = new Error('Connexion indisponible');
  await context.chargerPlanningPro();
  assert.equal(container.querySelector('.visit-progress'), updatedControls);
  assert.equal(toasts.at(-1)[0], 'Connexion indisponible');
  failure = null;
  visits = [];
  await context.chargerPlanningPro();
  assert.equal(container.querySelector('.visit-progress'), null);
  assert.equal(container.querySelector('.visit-notes-panel'), null);
  assert.match(toasts.at(-1)[0], /n’est plus disponible/);
  visits = [visit];
  await context.chargerPlanningPro();
  container.querySelector('.visit-progress').querySelector('textarea').value = 'Note privée';
  failure = Object.assign(new Error('Session expirée'), { status: 401 });
  await context.chargerPlanningPro();
  assert.equal(container.querySelector('.visit-card'), null);
  assert.equal(container.children[0].textContent, 'Session expirée');
});

test('shared visit tracking discards stale account, profile and refresh results', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const elements = {};
  const element = id => elements[id] ||= {
    children: ['Private information'],
    querySelectorAll() { return []; }, querySelector() { return this.button ||= {}; },
    reset() {},
    replaceChildren(...items) { this.children = items; },
    append(...items) { this.children.push(...items); }
  };
  const pending = [];
  const context = {
    connectedUser: { id: 'alice', role: 'aidant' }, activeSeniorProfileId: 'first',
    sharedFollowingRevision: 0, sharedFollowingLoadId: 0, consentLoadId: 0, effacerResumeLouis() {}, effacerApercuLouis() {},
    window: { generationLiaisonTranslate: text => text },
    document: { getElementById: element },
    planningRequest: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
    makeTextElement: (tag, text) => ({ textContent: text })
  };
  const start = page.indexOf('    function reinitialiserSuiviPartage()');
  const end = page.indexOf('    function renderVisitEvaluation(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  const older = context.chargerSuiviPartage('aidant');
  const newer = context.chargerSuiviPartage('aidant');
  pending[1].resolve({ visits: [] });
  await newer;
  pending[0].reject(new Error('Previous request'));
  await older;
  assert.match(element('aidant-live-following').children[0].textContent, /Aucune intervention/);

  const previousProfile = context.chargerSuiviPartage('aidant');
  context.reinitialiserSuiviPartage();
  context.activeSeniorProfileId = 'second';
  pending[2].resolve({ visits: [{ visitType: 'Private information' }] });
  await previousProfile;
  assert.equal(element('aidant-live-following').children.length, 0);

  const previousSession = context.chargerSuiviPartage('aidant');
  context.reinitialiserSuiviPartage();
  context.connectedUser = null;
  context.connectedUser = { id: 'alice', role: 'aidant' };
  pending[3].reject(new Error('Previous session'));
  await previousSession;
  assert.equal(element('aidant-live-following').children.length, 0);
});

test('team information submissions preserve edits and cannot affect a later session', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const elements = {};
  const element = id => elements[id] ||= {
    value: '', listeners: {}, button: { disabled: false },
    addEventListener(type, handler) { this.listeners[type] = handler; },
    querySelector() { return this.button; }
  };
  const pending = [];
  const toasts = [];
  const context = {
    connectedUser: { id: 'alice', role: 'aidant' }, activeSeniorProfileId: 'first',
    sharedFollowingRevision: 0,
    document: { getElementById: element }, window: { generationLiaisonTranslate: text => text },
    planningRequest: (url, options) => new Promise((resolve, reject) => pending.push({ url, options, resolve, reject })),
    showToast: (...args) => toasts.push(args)
  };
  const start = page.indexOf('    function configurerFormulairesInformationsPersonne()');
  const end = page.indexOf('    async function modifierConsentement(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  context.configurerFormulairesInformationsPersonne();
  const form = element('aidant-person-note-form');
  const submit = () => form.listeners.submit({ preventDefault() {} });
  element('aidant-note-recipient').value = 'team';
  element('aidant-note-content').value = 'Premier message';
  const first = submit();
  await submit();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].options.body.content, 'Premier message');
  element('aidant-note-content').value = 'Message modifié';
  pending[0].resolve({});
  await first;
  assert.equal(element('aidant-note-content').value, 'Message modifié');
  assert.equal(form.button.disabled, false);

  const second = submit();
  context.sharedFollowingRevision++;
  context.activeSeniorProfileId = 'second';
  form.button.disabled = false;
  element('aidant-note-content').value = 'Nouveau profil';
  pending[1].resolve({});
  await second;
  assert.equal(element('aidant-note-content').value, 'Nouveau profil');
  assert.equal(toasts.length, 1);
  assert.equal(form.button.disabled, false);

  const third = submit();
  context.sharedFollowingRevision++;
  form.button.disabled = false;
  pending[2].reject(new Error('Ancienne session'));
  await third;
  assert.equal(toasts.length, 1);
  element('aidant-note-recipient').value = '';
  await submit();
  assert.equal(pending.length, 3);
  assert.match(toasts.at(-1)[0], /équipe autorisée/);
});

test('late consent actions do not refresh another session', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  let resolveRequest;
  const effects = [];
  const context = {
    connectedUser: { id: 'alice', role: 'aidant' }, activeSeniorProfileId: 'first', sharedFollowingRevision: 0,
    planningRequest: () => new Promise(resolve => { resolveRequest = resolve; }),
    showToast: (...args) => effects.push(args),
    chargerConsentements: async () => effects.push('consent'),
    chargerSuiviPartage: async () => effects.push('following')
  };
  const start = page.indexOf('    async function modifierConsentement(');
  const end = page.indexOf('    function configurerFormulairesCoordination()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  const button = { disabled: false };
  const action = context.modifierConsentement({ id: 'team', consented: true }, 'aidant', button);
  context.sharedFollowingRevision++;
  context.activeSeniorProfileId = 'second';
  resolveRequest({});
  await action;
  assert.deepEqual(effects, []);
});

test('consent refresh retains only an authorized team and ignores previous-session results', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const makeElement = () => ({
    value: '', children: [],
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; this.value = ''; },
    add(item) { this.children.push(item); },
    addEventListener() {}
  });
  const elements = {};
  const element = id => elements[id] ||= makeElement();
  const pending = [];
  const context = {
    connectedUser: { id: 'alice', role: 'aidant' }, activeSeniorProfileId: 'first', consentLoadId: 0,
    window: { generationLiaisonTranslate: text => text },
    document: { getElementById: element, createElement: makeElement },
    Option: function(text, value) { this.text = text; this.value = value; },
    makeTextElement: (tag, text) => ({ textContent: text }),
    planningRequest: () => new Promise(resolve => pending.push(resolve))
  };
  const start = page.indexOf('    async function chargerConsentements(');
  const end = page.indexOf('    function configurerFormulairesInformationsPersonne()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  const select = element('aidant-note-recipient');
  select.value = 'team';
  const first = context.chargerConsentements('aidant');
  pending[0]([{ id: 'team', organizationName: 'Équipe', name: 'Personne', consented: true }]);
  await first;
  assert.equal(select.value, 'team');
  const older = context.chargerConsentements('aidant');
  const newer = context.chargerConsentements('aidant');
  select.value = 'other';
  pending[2]([
    { id: 'team', organizationName: 'Équipe', name: 'Personne', consented: true },
    { id: 'other', organizationName: 'Autre équipe', name: 'Personne', consented: true }
  ]);
  await newer;
  pending[1]([]);
  await older;
  assert.equal(select.value, 'other');
  const revoked = context.chargerConsentements('aidant');
  pending[3]([{ id: 'other', organizationName: 'Autre équipe', name: 'Personne', consented: false }]);
  await revoked;
  assert.equal(select.value, '');
  const previous = context.chargerConsentements('aidant');
  context.consentLoadId++;
  context.connectedUser = null;
  context.connectedUser = { id: 'alice', role: 'aidant' };
  pending[4]([{ id: 'old', organizationName: 'Ancienne équipe', name: 'Personne', consented: true }]);
  await previous;
  assert.equal(select.children.length, 1);
});

test('late visit progress cannot notify or refresh a later professional session', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  let resolveRequest;
  let rejectRequest;
  const effects = [];
  const context = {
    professionalSessionRevision: 0,
    planningRequest: () => new Promise((resolve, reject) => { resolveRequest = resolve; rejectRequest = reject; }),
    showToast: (...args) => effects.push(args),
    stageLabel: stage => stage,
    chargerPlanningPro: async () => effects.push('refresh')
  };
  const start = page.indexOf('    async function enregistrerEtapeVisite(');
  const end = page.indexOf('    function reinitialiserSuiviPartage()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  for (const succeeds of [true, false]) {
    const button = { disabled: false };
    const action = context.enregistrerEtapeVisite('visit', 'arrived', { value: '' }, { checked: false }, button);
    context.professionalSessionRevision++;
    if (succeeds) resolveRequest({}); else rejectRequest(new Error('Previous session'));
    await action;
    assert.deepEqual(effects, []);
  }
});

test('visit transmissions from a previous professional session do not update the page', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  let resolveRequest;
  const container = { children: [], replaceChildren(...items) { this.children = items; } };
  const context = {
    professionalSessionRevision: 0,
    planningRequest: () => new Promise(resolve => { resolveRequest = resolve; }),
    renderVisitNotes: (target, notes) => target.children.push(...notes)
  };
  const start = page.indexOf('    async function actualiserHistoriqueVisite(');
  const end = page.indexOf('    function creerFormulaireTransmission(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  const loading = context.actualiserHistoriqueVisite('visit', container);
  context.professionalSessionRevision++;
  resolveRequest({ notes: ['Previous session'] });
  await loading;
  assert.equal(container.children.length, 0);
});

test('a late transmission save does not notify or reload the next session', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const makeElement = tag => ({
    tag, value: 'text', style: {}, children: [], listeners: {},
    append(...items) { this.children.push(...items); },
    add() {}, setAttribute() {}, addEventListener(type, handler) { this.listeners[type] = handler; }
  });
  let resolveRequest;
  const effects = [];
  const context = {
    professionalSessionRevision: 0, document: { createElement: makeElement },
    window: { generationLiaisonTranslate: value => value },
    Option: function(text, value) { this.text = text; this.value = value; },
    makeTextElement: (tag, text) => Object.assign(makeElement(tag), { textContent: text }),
    planningRequest: () => new Promise(resolve => { resolveRequest = resolve; }),
    showToast: (...args) => effects.push(args)
  };
  const start = page.indexOf('    function creerFormulaireTransmission(');
  const end = page.indexOf('    function afficherJournalIntervenant(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  const form = context.creerFormulaireTransmission('visit', async () => effects.push('refresh'));
  const action = form.listeners.submit({ preventDefault() {} });
  context.professionalSessionRevision++;
  resolveRequest({});
  await action;
  assert.deepEqual(effects, []);
});

test('a late visit evaluation does not refresh another accompanied person', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const makeElement = tag => ({
    tag, children: [], listeners: {}, dataset: {}, classList: { toggle() {} },
    append(...items) { this.children.push(...items); },
    setAttribute() {}, addEventListener(type, handler) { this.listeners[type] = handler; },
    querySelectorAll() { return this.children; }, focus() {}
  });
  let resolveRequest;
  const effects = [];
  const context = {
    sharedFollowingRevision: 0, connectedUser: { id: 'alice', role: 'aidant' }, activeSeniorProfileId: 'first',
    window: { generationLiaisonTranslate: text => text },
    document: { createElement: makeElement },
    makeTextElement: (tag, text) => Object.assign(makeElement(tag), { textContent: text }),
    planningRequest: () => new Promise(resolve => { resolveRequest = resolve; }),
    showToast: (...args) => effects.push(args),
    chargerSuiviPartage: async () => effects.push('refresh')
  };
  const start = page.indexOf('    function renderVisitEvaluation(');
  const end = page.indexOf('    async function chargerConsentements(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  const container = makeElement('div');
  context.renderVisitEvaluation(container, { id: 'visit' }, 'aidant');
  const section = container.children[0];
  const pills = section.children[1];
  const save = section.children[3];
  pills.children[0].listeners.click();
  const action = save.listeners.click();
  context.activeSeniorProfileId = 'second';
  context.sharedFollowingRevision++;
  resolveRequest({});
  await action;
  assert.deepEqual(effects, []);
});

test('visit evaluation drafts survive refreshes and edits made while saving', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const makeElement = tag => ({
    tag, children: [], listeners: {}, dataset: {}, value: '', classList: { toggle() {} },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    setAttribute() {}, addEventListener(type, handler) { this.listeners[type] = handler; },
    querySelectorAll(selector) {
      if (selector === '.rating-pill') return this.children;
      const find = node => [
        ...(node.dataset?.followingDirty === 'true' ? [node] : []),
        ...(node.children || []).flatMap(find)
      ];
      return find(this);
    },
    focus() {}
  });
  const container = makeElement('div');
  const requests = [];
  const toasts = [];
  const context = {
    sharedFollowingRevision: 0, sharedFollowingLoadId: 0,
    connectedUser: { id: 'alice', role: 'aidant' }, activeSeniorProfileId: 'first',
    window: {
      generationLiaisonTranslate: text => text === 'Visite' ? 'Visit' : text,
      generationLiaisonTranslateError: (message, fallback) => message || fallback
    },
    document: { createElement: makeElement, getElementById: () => container },
    makeTextElement: (tag, text) => Object.assign(makeElement(tag), { textContent: text }),
    planningRequest: url => new Promise((resolve, reject) => requests.push({ url, resolve, reject })),
    formatDateTime: value => value, progressArray: () => [], renderVisitProgress() {},
    showToast: (...args) => toasts.push(args)
  };
  const start = page.indexOf('    function reinitialiserSuiviPartage()');
  const end = page.indexOf('    async function chargerConsentements(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  const data = { visits: [{ id: 'visit', visitType: 'Visite', scheduledAt: 'date', status: 'completed' }] };
  const initial = context.chargerSuiviPartage('aidant');
  requests[0].resolve(data);
  await initial;
  assert.equal(container.children[0].children[0].textContent, 'date · Visit');
  const section = container.children[0].children[3];
  const pills = section.children[1];
  const comment = section.children[2];
  const save = section.children[3];
  const cancel = section.children[4];
  const status = section.children[5];
  const refresh = context.chargerSuiviPartage('aidant');
  pills.children[2].listeners.click();
  comment.value = 'Premier texte';
  comment.listeners.input();
  requests[1].resolve(data);
  await refresh;
  assert.equal(container.children[0].children[3], section);
  const secondRefresh = context.chargerSuiviPartage('aidant');
  requests[2].resolve(data);
  await secondRefresh;
  assert.equal(container.children[0].children[3], section);

  const action = save.listeners.click();
  pills.children[0].listeners.click();
  assert.equal(save.disabled, true);
  pills.children[2].listeners.click();
  comment.value = 'Texte modifié pendant l’enregistrement';
  comment.listeners.input();
  requests[3].resolve({});
  await action;
  assert.equal(comment.value, 'Texte modifié pendant l’enregistrement');
  assert.equal(section.dataset.followingDirty, 'true');
  assert.match(status.textContent, /pas encore enregistrées/);
  assert.equal(cancel.hidden, false);
  cancel.listeners.click();
  assert.equal(comment.value, 'Premier texte');
  assert.equal(section.dataset.followingDirty, 'false');
  requests[4].resolve(data);
  await new Promise(resolve => setImmediate(resolve));
  const nextSection = container.children[0].children[3];
  nextSection.children[1].children[0].listeners.click();
  const failedRefresh = context.chargerSuiviPartage('aidant');
  requests[5].reject(new Error('Connexion indisponible'));
  await failedRefresh;
  assert.equal(container.children[0].children[3], nextSection);
  assert.equal(toasts.at(-1)[0], 'Connexion indisponible');
  const expired = context.chargerSuiviPartage('aidant');
  requests[6].reject(Object.assign(new Error('Session expirée'), { status: 401 }));
  await expired;
  assert.equal(container.children[0].textContent, 'Session expirée');
  const reloaded = context.chargerSuiviPartage('aidant');
  requests[7].resolve(data);
  await reloaded;
  container.children[0].children[3].children[1].children[0].listeners.click();
  const revoked = context.chargerSuiviPartage('aidant');
  requests[8].resolve({ visits: [] });
  await revoked;
  assert.equal(container.children.length, 1);
  assert.match(toasts.at(-1)[0], /n’est plus disponible/);
});

test('outdated coordinator responses cannot repopulate private team information', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const elements = {};
  const element = id => elements[id] ||= {
    value: '2026-03-29', textContent: '', children: [], dataset: {},
    querySelectorAll() { return []; }, querySelector() { return null; },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; }
  };
  let resolveCoordinator;
  let populateCount = 0;
  const context = {
    connectedUser: { id: 'alice', role: 'pro', isCoordinator: true }, planningLoadId: 0,
    window: { generationLiaisonTranslate: text => text },
    planningState: { members: [] }, document: { getElementById: element },
    planningRequest: async url => url.includes('/today?')
      ? { visits: [] } : new Promise(resolve => { resolveCoordinator = resolve; }),
    updatePlanningDateTitle() {}, afficherJournalIntervenant() {},
    makeTextElement: (tag, text) => ({ textContent: text }),
    remplirSelecteursCoordination() { populateCount++; },
    afficherHistoriqueCoordinateur() { populateCount++; },
    afficherPartenairesServices() { populateCount++; }
  };
  const start = page.indexOf('    async function chargerPlanningPro()');
  const end = page.indexOf('    async function chargerPlanningServices()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  const loading = context.chargerPlanningPro();
  await new Promise(resolve => setImmediate(resolve));
  context.connectedUser = { id: 'alice', role: 'pro', isCoordinator: false };
  resolveCoordinator({ members: ['Private information'], recipients: [], visits: [], servicePartners: [] });
  await loading;
  assert.equal(populateCount, 0);
  assert.equal(context.planningState.members.length, 0);
  assert.equal(element('coordinator-summary').textContent, '');
});

test('withdrawing consent or switching recipient invalidates an in-flight home location', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const elements = {};
  const element = id => elements[id] ||= {
    value: '', checked: false, textContent: '', listeners: {},
    addEventListener(type, handler) { this.listeners[type] = handler; }
  };
  element('contact-recipient').value = 'first';
  element('contact-location-consent').checked = true;
  let resolveLocation;
  const context = {
    recipientLocationRevision: 0, recipientHomeCoordinates: null, contactDraftRecipientId: 'first',
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text, confirm: () => true },
    obtenirPositionActuelle: () => new Promise(resolve => { resolveLocation = resolve; }),
    messagePositionEnregistree: () => 'Position saved', showToast() {}
  };
  const start = page.indexOf("        document.getElementById('contact-recipient').addEventListener('change'");
  const end = page.indexOf("        document.getElementById('member-form').addEventListener('submit'", start);
  assert.ok(start >= 0 && end > start);
  const helperStart = page.indexOf('    function effacerBrouillonCoordonnees()');
  const helperEnd = page.indexOf('    function remplirSelecteursCoordination()', helperStart);
  vm.runInNewContext(page.slice(helperStart, helperEnd) + page.slice(start, end), context);
  const first = element('contact-home-location-button').listeners.click();
  element('contact-location-consent').checked = false;
  element('contact-location-consent').listeners.change({ currentTarget: element('contact-location-consent') });
  resolveLocation({ latitude: 48, longitude: 2 });
  await first;
  assert.equal(context.recipientHomeCoordinates, null);
  assert.equal(element('contact-home-location-status').textContent, 'Position GPS non relevée.');
  element('contact-location-consent').checked = true;
  const second = element('contact-home-location-button').listeners.click();
  element('contact-phone').value = '12345';
  element('contact-recipient').value = 'second';
  context.window.confirm = () => false;
  element('contact-recipient').listeners.change({ currentTarget: element('contact-recipient') });
  assert.equal(element('contact-recipient').value, 'first');
  assert.equal(element('contact-phone').value, '12345');
  context.window.confirm = () => true;
  element('contact-recipient').value = 'second';
  element('contact-recipient').listeners.change({ currentTarget: element('contact-recipient') });
  resolveLocation({ latitude: 48, longitude: 2 });
  await second;
  assert.equal(context.recipientHomeCoordinates, null);
  assert.equal(element('contact-location-consent').checked, false);
  assert.equal(element('contact-phone').value, '');
});

test('late coordination submissions cannot change the next session', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const elements = {};
  const element = id => elements[id] ||= {
    value: id === 'visit-datetime' ? '2026-03-29T10:00' : 'value',
    checked: true, listeners: {}, resetCount: 0,
    addEventListener(type, handler) { this.listeners[type] = handler; },
    reset() { this.resetCount++; }
  };
  let resolveRequest;
  let rejectRequest;
  let requestBody;
  const effects = [];
  const context = {
    professionalSessionRevision: 0, recipientHomeCoordinates: null,
    document: { getElementById: element },
    planningRequest: (url, options) => {
      requestBody = options.body;
      return new Promise((resolve, reject) => { resolveRequest = resolve; rejectRequest = reject; });
    },
    showToast: (...args) => effects.push(args),
    chargerPlanningPro: async () => effects.push('planning'),
    chargerPlanningServices: async () => effects.push('services')
  };
  const start = page.indexOf("        document.getElementById('member-form').addEventListener('submit'");
  const end = page.lastIndexOf('\n    }', page.indexOf("    document.getElementById('resident-login-section')", start));
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  for (const id of ['member-form', 'service-partner-form', 'recipient-form', 'contact-form', 'visit-form']) {
    for (const succeeds of [true, false]) {
      const form = element(id);
      const pending = form.listeners.submit({ preventDefault() {}, currentTarget: form });
      if (id === 'visit-form') assert.equal(requestBody.scheduledAt, '2026-03-29T10:00');
      context.professionalSessionRevision++;
      if (succeeds) resolveRequest({}); else rejectRequest(new Error('Previous session'));
      await pending;
      assert.equal(form.resetCount, 0, id);
      assert.deepEqual(effects, [], id);
    }
  }
});

test('professional location requests cannot update a later session', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const elements = {};
  const button = { disabled: false };
  const element = id => elements[id] ||= {
    value: '30', textContent: '', listeners: {},
    addEventListener(type, handler) { this.listeners[type] = handler; },
    querySelector() { return button; }
  };
  let resolveLocation;
  let resolveSave;
  const toasts = [];
  const context = {
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text },
    professionalLocationRevision: 0, professionalSessionRevision: 0,
    communeSearches: { professional: {} },
    professionalHomeCoordinates: null, connectedUser: { id: 'alice', hasHomeLocation: true },
    obtenirPositionActuelle: () => new Promise(resolve => { resolveLocation = resolve; }),
    planningRequest: () => new Promise(resolve => { resolveSave = resolve; }),
    showToast: (...args) => toasts.push(args),
    messagePositionEnregistree: () => 'Position saved'
  };
  const start = page.indexOf("        document.getElementById('pro-home-location-button').addEventListener");
  const end = page.indexOf("        document.getElementById('contact-recipient').addEventListener", start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  const location = element('pro-home-location-button').listeners.click();
  context.professionalLocationRevision++;
  resolveLocation({ latitude: 48, longitude: 2 });
  await location;
  assert.equal(context.professionalHomeCoordinates, null);
  const save = element('professional-location-form').listeners.submit({
    preventDefault() {}, currentTarget: element('professional-location-form')
  });
  context.professionalSessionRevision++;
  context.connectedUser = { id: 'bob' };
  resolveSave({ serviceRadiusKm: 30 });
  await save;
  assert.equal(context.connectedUser.id, 'bob');
  assert.equal(context.connectedUser.serviceRadiusKm, undefined);
  assert.deepEqual(toasts, []);
});

test('professional municipality lookup cannot overwrite a newer choice', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const elements = {};
  const element = id => elements[id] ||= {
    value: '', hidden: false, textContent: '', listeners: {},
    addEventListener(type, handler) { this.listeners[type] = handler; }
  };
  const requests = [];
  const context = {
    document: { getElementById: element },
    window: { generationLiaisonTranslate: text => text, generationLiaisonTranslateError: text => text },
    professionalLocationRevision: 0, professionalHomeCoordinates: null,
    communeSearches: { professional: {} },
    choisirCommune: () => new Promise(resolve => requests.push(resolve))
  };
  const start = page.indexOf('        const choisirCommuneProfessionnelle = async () => {');
  const end = page.indexOf("        document.getElementById('pro-home-location-button').addEventListener", start);
  vm.runInNewContext(page.slice(start, end), context);
  element('pro-home-city').value = 'Paris';
  const first = element('pro-city-search').listeners.click();
  element('pro-home-city').value = 'Lyon';
  element('pro-home-city').listeners.input();
  const second = element('pro-city-search').listeners.click();
  requests[1]({ latitude: 45.7, longitude: 4.8, name: 'Lyon' });
  await second;
  requests[0]({ latitude: 48.8, longitude: 2.3, name: 'Paris' });
  await first;
  assert.equal(context.professionalHomeCoordinates.name, 'Lyon');
  assert.match(element('pro-home-location-status').textContent, /Lyon/);
});

test('refreshing coordination choices preserves valid selections and invalidates revoked recipients', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const elements = {};
  const element = id => elements[id] ||= {
    id, value: '', checked: true, textContent: '', children: [],
    replaceChildren(...children) { this.children = children; },
    add(child) { this.children.push(child); }
  };
  const context = {
    document: { getElementById: element },
    Option: function(text, value) { this.text = text; this.value = value; },
    planningState: {
      members: [{ id: 1, name: 'Alice', email: 'alice@example.test' }],
      recipients: [{ id: 'bob', name: 'Bob', consented: true }]
    },
    recipientLocationRevision: 0, recipientHomeCoordinates: { latitude: 48, longitude: 2 },
    contactDraftRecipientId: 'bob', window: { generationLiaisonTranslate: text => text }, showToast() {}
  };
  const start = page.indexOf('    function effacerBrouillonCoordonnees()');
  const end = page.indexOf('    async function enregistrerEtapeVisite(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  element('contact-recipient').value = 'bob';
  element('visit-recipient').value = 'bob';
  element('visit-member').value = '1';
  element('service-partner-member').value = '1';
  element('contact-phone').value = '12345';
  context.remplirSelecteursCoordination();
  assert.equal(element('contact-recipient').value, 'bob');
  assert.equal(element('visit-recipient').value, 'bob');
  assert.equal(element('visit-member').value, '1');
  assert.equal(element('service-partner-member').value, '1');
  assert.equal(context.recipientHomeCoordinates.latitude, 48);
  assert.equal(context.recipientLocationRevision, 0);
  assert.equal(element('contact-location-consent').checked, true);
  assert.equal(element('contact-phone').value, '12345');

  context.planningState.recipients[0].consented = false;
  context.planningState.members = [];
  context.remplirSelecteursCoordination();
  assert.equal(context.recipientHomeCoordinates, null);
  assert.equal(context.recipientLocationRevision, 1);
  assert.equal(element('contact-location-consent').checked, false);
  assert.equal(element('contact-recipient').value, '');
  assert.equal(element('visit-recipient').value, '');
  assert.equal(element('visit-member').value, '');
  assert.equal(element('service-partner-member').value, '');
  assert.equal(element('contact-phone').value, '');
});

test('calendar reset removes private data and invalidates a request from a previous session', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const elements = {};
  const element = id => elements[id] ||= {
    dataset: { owner: 'alice', googleSettingsTranslation: 'old', enabled: 'true' },
    textContent: 'Private information', hidden: false, disabled: false, children: ['Private information'],
    button: { disabled: true }, querySelector() { return this.button; },
    setAttribute() {}, removeAttribute() {},
    replaceChildren(...items) { this.children = items; },
    reset() { this.resetCount = (this.resetCount || 0) + 1; }
  };
  let resolveRequest;
  let renders = 0;
  const context = {
    window: app.window, connectedUser: { id: 'alice' }, calendarDate: '2026-03-29',
    personalPickerMonth: '', calendarPendingDeletions: new Map(), calendarUncertainDeletions: new Map(), uncertainPersonalEventDate: '', uncertainPersonalEventActive: false, uncertainBirthday: null,
    calendarView: 'week', calendarEvents: [{ title: 'Private information' }],
    calendarLoadId: 0, calendarRevision: 0, calendarSessionRevision: 0, calendarRequestsLoadId: 0, calendarSettingsLoadId: 0,
    document: { getElementById: element }, Date,
    renderCalendar() { renders++; },
    planningRequest: () => new Promise(resolve => { resolveRequest = resolve; })
  };
  const extract = (start, end) => {
    const from = page.indexOf(start);
    const to = page.indexOf(end, from);
    assert.ok(from >= 0 && to > from);
    return page.slice(from, to);
  };
  vm.runInNewContext(
    extract('    function dateInputValue(date)', '    function dateTimeInputValue(date)') +
    extract('    function calendarBounds()', '    function calendarEventDate(') +
    extract('    function reinitialiserCalendrier(', '    function reinitialiserPartagesAgenda()') +
    extract('    async function chargerCalendrier()', '    async function chargerModificationsGoogle()'), context
  );
  const loading = context.chargerCalendrier();
  element('personal-event-duration').value = '90';
  context.uncertainPersonalEventDate = '2027-06-15';
  context.uncertainPersonalEventActive = true;
  context.uncertainBirthday = { name: 'Alice', birthDate: '2000-02-29' };
  context.calendarUncertainDeletions.set('one', 0);
  context.reinitialiserCalendrier();
  assert.equal(context.uncertainPersonalEventActive, true);
  assert.equal(context.uncertainPersonalEventDate, '2027-06-15');
  assert.equal(context.uncertainBirthday.name, 'Alice');
  assert.equal(element('personal-event-form').button.disabled, true);
  assert.equal(context.calendarSessionRevision, 0);
  context.reinitialiserCalendrier(true);
  assert.equal(element('personal-event-form').resetCount, 1);
  assert.equal(element('personal-event-duration').value, '60');
  assert.equal(context.uncertainPersonalEventDate, '');
  assert.equal(context.uncertainPersonalEventActive, false);
  assert.equal(context.uncertainBirthday, null);
  assert.equal(context.calendarSessionRevision, 1);
  assert.equal(element('personal-event-view-date').hidden, true);
  assert.equal(context.calendarUncertainDeletions.size, 0);
  assert.equal(element('birthday-form').resetCount, 1);
  assert.equal(element('calendar-week-summary').hidden, true);
  assert.equal(element('calendar-google-settings').hidden, true);
  assert.equal(element('calendar-google-sync-toggle').disabled, true);
  assert.equal(element('calendar-google-requests').dataset.owner, undefined);
  assert.equal(context.calendarDate, '');
  assert.equal(context.calendarEvents.length, 0);
  resolveRequest({ events: [{ title: 'Previous session' }] });
  await loading;
  assert.equal(renders, 0);
  assert.equal(context.calendarEvents.length, 0);
  assert.equal(element('calendar-message').textContent, '');
  context.reinitialiserCalendrier();
  assert.equal(element('personal-event-form').resetCount, 1);
  assert.equal(element('birthday-form').resetCount, 1);
});

test('Google connection return messages use the selected language and remove the result from the URL', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const start = page.indexOf('        const calendarResult = new URLSearchParams(');
  const end = page.indexOf("        document.getElementById('planning-previous-day')", start);
  assert.ok(start >= 0 && end > start);
  for (const [result, expected, success] of [
    ['connected', 'Google Calendar connected. You can re-enable schedule synchronization in settings if you wish.', true],
    ['denied', 'Google Calendar authorization was denied.', false],
    ['error', 'Google Calendar connection failed.', false]
  ]) {
    let toast, replaced;
    const url = `https://example.test/app-mobile.html?calendar=${result}&other=kept#agenda`;
    app.window.location = { search: `?calendar=${result}&other=kept`, href: url };
    app.window.history = { replaceState: (state, title, path) => { replaced = path; } };
    vm.runInNewContext(page.slice(start, end), {
      window: app.window, URL, URLSearchParams, showToast: (...args) => { toast = args; }
    });
    assert.deepEqual(toast, [expected, success]);
    assert.equal(replaced, '/app-mobile.html?other=kept#agenda');
  }
});

test('calendar sharing translates consent controls without changing names or decisions', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const node = () => ({
    children: [], dataset: {}, hidden: false, textContent: '', listeners: {},
    classList: { contains: () => true },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    querySelectorAll: function () { return this.children.flatMap(child => child.tag === 'button' ? [child] : child.querySelectorAll()); },
    addEventListener(event, callback) { this.listeners[event] = callback; }
  });
  const elements = {};
  const element = id => elements[id] ||= node();
  const partners = [
    { userId: '1', name: 'Accepter', incoming: { id: 'incoming', status: 'pending' }, outgoing: { id: 'outgoing', status: 'pending' } },
    { userId: '2', name: 'Anne', incoming: { id: 'shared', status: 'accepted' }, outgoing: { id: 'other', status: 'accepted' } },
    { userId: '3', name: 'Marie' }
  ];
  const requests = [];
  const context = {
    window: app.window, connectedUser: { id: 'senior' }, calendarDate: null, uncertainPersonalEventDate: '', uncertainPersonalEventActive: false, uncertainBirthday: null,
    activeSeniorProfileId: '', agendaSharesLoadId: 0, agendaSharesRevision: 0, agendaSharesActionPending: false,
    actualiserFuseauAgenda() {}, actualiserJourRendezVousSaisi() {}, actualiserJourAnniversaire() {},
    renderPersonalEventDatePicker() {},
    document: {
      getElementById: element, createElement: tag => Object.assign(node(), { tag }),
      querySelectorAll: selector => selector.startsWith('#agenda-shares')
        ? element('agenda-shares').children.flatMap(row =>
          row.children.filter(child => child.dataset.agendaShareTranslation))
        : []
    },
    makeTextElement: (tag, text) => Object.assign(node(), { tag, textContent: text }),
    definirMessageFormulaireAgenda: (target, text, canTranslate) => {
      target.textContent = canTranslate ? app.window.generationLiaisonTranslate(text) : text;
    },
    planningRequest: async (url, options) => {
      requests.push({ url, options });
      return options ? {} : { partners };
    },
    chargerCalendrier() {}, renderCalendar() { throw new Error('Calendar should not render without a date'); }
  };
  const start = page.indexOf('    function actualiserLangueAgenda()');
  const end = page.indexOf('    async function chargerCalendrier()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  await context.chargerPartagesAgenda();
  const rows = element('agenda-shares').children;
  assert.equal(element('agenda-shares-card').hidden, false);
  assert.deepEqual(rows[0].children.map(child => child.textContent), [
    'Accepter', 'This person has requested access to your calendar.', 'Accept', 'Reject',
    'Request sent, awaiting a response.', 'Cancel my request'
  ]);
  assert.deepEqual(rows[1].children.map(child => child.textContent), [
    'Anne', 'This person can view your calendar.', 'Remove access',
    'Their calendar is displayed in yours.', 'Stop comparing'
  ]);
  assert.equal(rows[2].children[1].textContent, 'Request to compare our calendars');
  app.window.generationLiaisonSetLanguage('fr');
  context.actualiserLangueAgenda();
  assert.equal(rows[0].children[0].textContent, 'Accepter');
  assert.equal(rows[0].children[1].textContent, 'Cette personne demande à voir votre agenda.');
  assert.equal(rows[0].children[2].textContent, 'Accepter');
  app.window.generationLiaisonSetLanguage('en');
  context.actualiserLangueAgenda();
  await rows[0].children[2].listeners.click();
  assert.equal(requests[1].url, '/api/agenda/shares/incoming');
  assert.equal(requests[1].options.body.decision, 'accept');
});

function setupCalendarSharing() {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const node = tag => ({
    tag, children: [], dataset: {}, hidden: false, disabled: false, textContent: '', listeners: {},
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    querySelectorAll() { return this.children.flatMap(child => child.tag === 'button' ? [child] : child.querySelectorAll()); },
    addEventListener(event, callback) { this.listeners[event] = callback; }
  });
  const elements = {};
  const element = id => elements[id] ||= node('div');
  const pending = [];
  let refreshes = 0;
  const context = {
    window: app.window, connectedUser: { id: 'alice' }, activeSeniorProfileId: 'senior-a',
    agendaSharesLoadId: 0, agendaSharesRevision: 0, agendaSharesActionPending: false,
    document: { getElementById: element, createElement: node },
    makeTextElement: (tag, text) => Object.assign(node(tag), { textContent: text }),
    planningRequest: (url, options) => new Promise((resolve, reject) => {
      pending.push({ url, options, resolve, reject });
    }),
    chargerCalendrier: () => { refreshes++; }
  };
  const start = page.indexOf('    function reinitialiserPartagesAgenda()');
  const end = page.indexOf('    async function chargerCalendrier()', start);
  const helperStart = page.indexOf('    function definirMessageFormulaireAgenda(');
  const helperEnd = page.indexOf('    function texteModificationGoogle(', helperStart);
  assert.ok(start >= 0 && end > start && helperStart >= 0 && helperEnd > helperStart);
  vm.runInNewContext(page.slice(helperStart, helperEnd) + page.slice(start, end), context);
  return { context, element, pending, refreshes: () => refreshes };
}

test('calendar sharing ignores out-of-order loads and clears old account and profile data', async () => {
  const { context, element, pending } = setupCalendarSharing();
  const first = context.chargerPartagesAgenda();
  const second = context.chargerPartagesAgenda();
  pending[1].resolve({ partners: [{ userId: '2', name: 'Current' }] });
  await second;
  pending[0].resolve({ partners: [{ userId: '1', name: 'Stale' }] });
  await first;
  assert.equal(element('agenda-shares').children[0].children[0].textContent, 'Current');
  const staleFailure = context.chargerPartagesAgenda();
  const latest = context.chargerPartagesAgenda();
  pending[3].resolve({ partners: [{ userId: '4', name: 'Latest' }] });
  await latest;
  pending[2].reject(new Error('Outdated error'));
  await staleFailure;
  assert.equal(element('agenda-shares').children[0].children[0].textContent, 'Latest');
  const third = context.chargerPartagesAgenda();
  context.reinitialiserPartagesAgenda();
  context.connectedUser = { id: 'alice' };
  context.activeSeniorProfileId = 'senior-b';
  pending[4].resolve({ partners: [{ userId: '3', name: 'Previous profile' }] });
  await third;
  assert.equal(element('agenda-shares-card').hidden, true);
  assert.deepEqual(element('agenda-shares').children, []);
});

test('calendar sharing is cleared on account and accompanied-profile changes', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const login = page.slice(page.indexOf('    async function setAuthenticatedView(user)'), page.indexOf('        connectedUser = user;'));
  const logoutStart = page.indexOf('    async function deconnecterUtilisateur(');
  const logout = page.slice(logoutStart, page.indexOf("        activeSeniorProfileId = '';", logoutStart));
  const profileStart = page.indexOf("        document.getElementById('aidant-senior-select').addEventListener('change'");
  const profile = page.slice(profileStart, page.indexOf("        document.getElementById('aidant-refresh-seniors')", profileStart));
  assert.match(login, /if \(connectedUser\?\.id !== user\.id\) \{\s*reinitialiserCalendrier\(true\);\s*reinitialiserPartagesAgenda\(\)/);
  assert.match(logout, /connectedUser = null;\s*reinitialiserCalendrier\(true\);\s*reinitialiserPartagesAgenda\(\)/);
  assert.match(profile, /reinitialiserPartagesAgenda\(\)/);
});

test('calendar sharing exposes load and action failures without losing the error during refresh', async () => {
  const { context, element, pending, refreshes } = setupCalendarSharing();
  const loading = context.chargerPartagesAgenda();
  pending[0].reject(new Error());
  await loading;
  assert.equal(element('agenda-shares-card').hidden, false);
  assert.equal(element('agenda-shares').children[0].textContent, 'Unable to load calendar shares.');
  assert.equal(element('agenda-shares').children[1].textContent, 'Try again');
  const retry = element('agenda-shares').children[1].listeners.click();
  pending[1].resolve({ partners: [{ userId: 'other', name: 'Anne',
    incoming: { id: 'request', status: 'pending' } }] });
  await retry;
  const row = element('agenda-shares').children[0];
  const accept = row.children[2];
  const action = accept.listeners.click();
  assert.equal(accept.disabled, true);
  assert.equal(row.children[3].disabled, true);
  await context.chargerPartagesAgenda();
  await row.children[3].listeners.click();
  assert.equal(pending.length, 3);
  pending[2].reject(new Error('Connexion indisponible'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pending[3].url, '/api/agenda/shares');
  pending[3].resolve({ partners: [] });
  await action;
  assert.equal(element('agenda-shares-card').hidden, false);
  assert.equal(element('agenda-shares-status').textContent, 'Connexion indisponible');
  assert.equal(refreshes(), 1);
  assert.equal(accept.disabled, false);
});

test('an unfinished sharing action does not refresh or reveal an old account', async () => {
  const { context, element, pending, refreshes } = setupCalendarSharing();
  const load = context.chargerPartagesAgenda();
  pending[0].resolve({ partners: [{ userId: 'other', name: 'Anne',
    incoming: { id: 'request', status: 'pending' } }] });
  await load;
  const action = element('agenda-shares').children[0].children[2].listeners.click();
  context.reinitialiserPartagesAgenda();
  context.connectedUser = { id: 'other-user' };
  pending[1].reject(new Error('Old account error'));
  await action;
  assert.equal(element('agenda-shares-status').textContent, '');
  assert.equal(pending.length, 2);
  assert.equal(refreshes(), 0);
});

test('Google calendar changes translate dates and consent actions without changing errors', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const node = () => ({
    children: [], dataset: {}, hidden: false, textContent: '', listeners: {},
    classList: { contains: () => true },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    addEventListener(event, callback) { this.listeners[event] = callback; }
  });
  const elements = {};
  const element = id => elements[id] ||= node();
  const descendants = parent => parent.children.flatMap(child => [child, ...descendants(child)]);
  let resolveRequest;
  const responses = [];
  const context = {
    window: app.window, connectedUser: { id: 'senior', role: 'senior' },
    calendarDate: null, calendarRequestsLoadId: 0, uncertainPersonalEventDate: '', uncertainPersonalEventActive: false,
    uncertainBirthday: null, Intl, Date,
    actualiserFuseauAgenda() {}, actualiserJourRendezVousSaisi() {}, renderPersonalEventDatePicker() {}, actualiserJourAnniversaire() {},
    document: {
      getElementById: element, createElement: node,
      createTextNode: text => Object.assign(node(), { textContent: text }),
      querySelectorAll: selector => selector.startsWith('#calendar-google-requests')
        ? descendants(element('calendar-google-requests')).filter(child =>
          selector.includes('data-google-date') ? child.dataset.googleDate : child.dataset.googleTranslation)
        : []
    },
    makeTextElement: (tag, text, className) => Object.assign(node(), { tag, textContent: text, className }),
    planningRequest: () => new Promise(resolve => { resolveRequest = resolve; }),
    repondreModificationGoogle: (...args) => responses.push(args)
  };
  const start = page.indexOf('    function actualiserLangueAgenda()');
  const end = page.indexOf('    async function chargerParametresGooglePlanning()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  const loading = context.chargerModificationsGoogle();
  assert.equal(element('calendar-google-requests').children[0].textContent, 'Loading requests…');
  resolveRequest({ requests: [{
    id: 'request', kind: 'visit', scheduledAt: '2026-03-29T01:30:00Z', error: 'Votre réponse',
    proposal: { action: 'move', start: '2026-03-29T02:30:00Z', duration: 30,
      professionalApproved: true, familyApproved: false }
  }, {
    id: 'cancel', kind: 'service', scheduledAt: '2026-03-29T01:30:00Z',
    proposal: { action: 'cancel', professionalApproved: false, familyApproved: true }
  }, {
    id: 'paused', kind: 'visit', scheduledAt: '2026-03-29T01:30:00Z', paused: true
  }, {
    id: 'restore', kind: 'visit', scheduledAt: '2026-03-29T01:30:00Z', state: 'restore'
  }] });
  await loading;
  const card = element('calendar-google-requests').children[0];
  assert.equal(card.children[0].children[0].textContent, 'Visit');
  assert.match(card.children[0].children[2].textContent, /3:30 AM/);
  assert.equal(card.children[1].textContent, 'Votre réponse');
  assert.equal(card.children[2].children[0].textContent, 'Rescheduling requested:');
  assert.match(card.children[2].children[2].textContent, /4:30 AM/);
  assert.equal(card.children[3].children[2].textContent, 'approved');
  assert.equal(card.children[3].children[6].textContent, 'pending');
  const approve = card.children[4].children[0];
  assert.equal(approve.textContent, 'Approve');
  assert.equal(card.children[4].children[1].textContent, 'Reject');
  const cards = element('calendar-google-requests').children;
  assert.equal(cards[1].children[1].textContent, 'Cancellation requested from Google.');
  assert.equal(cards[1].children[3].children.length, 1);
  assert.equal(cards[2].children[1].textContent, 'Synchronization paused by the professional.');
  assert.equal(cards[3].children[1].textContent, 'Change rejected: restoring the Google event.');
  assert.match(page, /Les horaires sont affichés à l’heure de Paris\./);
  assert.equal(app.window.generationLiaisonTranslate('Les horaires sont affichés à l’heure de Paris.'), 'Times are shown in Paris time.');
  app.window.generationLiaisonSetLanguage('fr');
  context.actualiserLangueAgenda();
  assert.equal(card.children[0].children[0].textContent, 'Visite');
  assert.match(card.children[0].children[2].textContent, /03:30/);
  assert.equal(card.children[1].textContent, 'Votre réponse');
  assert.equal(approve.textContent, 'Valider');
  approve.listeners.click();
  assert.equal(responses[0][0], 'request');
  assert.equal(responses[0][1], 'approve');
  assert.equal(responses[0][2], approve);
});

test('Google change confirmation explains both approvals in English', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  let confirmation;
  app.window.confirm = text => { confirmation = text; return false; };
  const context = { window: app.window };
  const start = page.indexOf('    async function repondreModificationGoogle(');
  const end = page.indexOf('    async function confirmerReconnexionGoogle(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  await context.repondreModificationGoogle('request', 'approve', {});
  assert.equal(confirmation, 'Confirm your approval of this change? The appointment will change only after both parties approve.');
  await context.repondreModificationGoogle('request', 'reject', {});
  assert.equal(confirmation, 'Reject this change and keep the current appointment?');
});

test('Google change loading and fallback errors follow the selected language', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const container = {
    dataset: {}, children: [],
    replaceChildren(...items) { this.children = items; },
    append(...items) { this.children.push(...items); }
  };
  let rejectRequest;
  const context = {
    window: app.window, connectedUser: { id: 'senior' }, calendarRequestsLoadId: 0,
    document: { getElementById: () => container },
    makeTextElement: (tag, text) => ({ dataset: {}, textContent: text }),
    planningRequest: () => new Promise((resolve, reject) => { rejectRequest = reject; })
  };
  const start = page.indexOf('    function formaterDateModificationGoogle(');
  const end = page.indexOf('    async function chargerParametresGooglePlanning()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  const loading = context.chargerModificationsGoogle();
  assert.equal(container.children[0].textContent, 'Loading requests…');
  rejectRequest(new Error());
  await loading;
  assert.equal(container.children[0].textContent, 'Unable to load Google changes.');
  assert.equal(container.children[0].dataset.googleTranslation, 'Impossible de charger les modifications Google.');
});

test('Google synchronization settings translate live without changing server errors or controls', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const elements = {};
  const element = id => elements[id] ||= { dataset: {}, hidden: false, disabled: false, textContent: '' };
  let resolveRequest;
  const context = {
    window: app.window, connectedUser: { id: 'professional', role: 'pro' }, calendarSettingsLoadId: 0,
    document: {
      getElementById: element,
      querySelectorAll: () => Object.values(elements).filter(item => item.dataset.googleSettingsTranslation)
    },
    planningRequest: () => new Promise(resolve => { resolveRequest = resolve; })
  };
  const start = page.indexOf('    function definirTexteReglageGoogle(');
  const end = page.indexOf('    async function modifierSynchronisationGoogle()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  const loading = context.chargerParametresGooglePlanning();
  assert.equal(element('calendar-google-sync-status').textContent, 'Checking synchronization…');
  assert.equal(element('calendar-google-sync-toggle').disabled, true);
  resolveRequest({ connected: true, enabled: true, needsReconnect: false });
  await loading;
  const status = element('calendar-google-sync-status');
  const toggle = element('calendar-google-sync-toggle');
  assert.equal(status.textContent, 'Schedule synchronization is on.');
  assert.equal(toggle.textContent, 'Pause');
  assert.equal(toggle.dataset.enabled, 'true');
  assert.equal(toggle.disabled, false);
  app.window.generationLiaisonSetLanguage('fr');
  context.actualiserLangueReglagesGoogle();
  assert.equal(status.textContent, 'Synchronisation du planning activée.');
  assert.equal(toggle.textContent, 'Mettre en pause');
  assert.equal(toggle.dataset.enabled, 'true');
  app.window.generationLiaisonSetLanguage('en');
  const errorLoad = context.chargerParametresGooglePlanning();
  resolveRequest({ connected: true, enabled: false, needsReconnect: true,
    workerError: 'Synchronisation du planning activée.' });
  await errorLoad;
  assert.equal(status.textContent, 'Synchronisation du planning activée.');
  assert.equal(toggle.disabled, true);
  assert.equal(element('calendar-google-same').hidden, false);
  assert.equal(element('calendar-google-new').hidden, false);
  context.actualiserLangueReglagesGoogle();
  assert.equal(status.textContent, 'Synchronisation du planning activée.');
  const workerErrorLoad = context.chargerParametresGooglePlanning();
  resolveRequest({ connected: true, enabled: false, needsReconnect: true,
    workerError: 'Le service de synchronisation du planning est indisponible. Réessayez plus tard.' });
  await workerErrorLoad;
  assert.equal(status.textContent, 'The schedule synchronization service is unavailable. Try again later.');
  app.window.generationLiaisonSetLanguage('fr');
  context.actualiserLangueReglagesGoogle();
  assert.equal(status.textContent, 'Le service de synchronisation du planning est indisponible. Réessayez plus tard.');
  app.window.generationLiaisonSetLanguage('en');
  const staleLoad = context.chargerParametresGooglePlanning();
  context.connectedUser = { id: 'other', role: 'pro' };
  resolveRequest({ connected: true, enabled: true });
  await staleLoad;
  assert.equal(toggle.disabled, true);
});

test('Google synchronization confirmations explain consequences before changing settings', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const button = { dataset: { enabled: 'false' }, disabled: false };
  const confirmations = [];
  app.window.confirm = text => { confirmations.push(text); return false; };
  const context = {
    window: app.window, calendarRevision: 0, document: { getElementById: () => button },
    planningRequest() { throw new Error('Rejected confirmation must not make a request'); }
  };
  const start = page.indexOf('    async function modifierSynchronisationGoogle()');
  const end = page.indexOf('    function decalerCalendrier(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  await context.modifierSynchronisationGoogle();
  assert.match(confirmations[0], /dates and durations.*generic title and no name/);
  button.dataset.enabled = 'true';
  await context.modifierSynchronisationGoogle();
  assert.match(confirmations[1], /already copied will remain in Google/);
  await context.confirmerReconnexionGoogle(button);
  assert.match(confirmations[2], /exactly the same Google account and calendar/);
  await context.changerAgendaGoogle(button);
  assert.match(confirmations[3], /Pending Google requests will be abandoned without changing appointments/);
  assert.equal(button.disabled, false);
});

test('confirmed Google synchronization actions retain their request semantics', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const button = { dataset: { enabled: 'false' }, disabled: false };
  app.window.confirm = () => true;
  const calls = [];
  const messages = [];
  const context = {
    window: app.window, calendarRevision: 0, document: { getElementById: () => button },
    planningRequest: async (url, options) => { calls.push({ url, options }); return {}; },
    chargerParametresGooglePlanning: async () => {},
    chargerModificationsGoogle: async () => {},
    showToast: message => messages.push(message)
  };
  const start = page.indexOf('    async function modifierSynchronisationGoogle()');
  const end = page.indexOf('    function decalerCalendrier(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  await context.modifierSynchronisationGoogle();
  assert.equal(calls[0].url, '/api/calendar/planning/status');
  assert.equal(calls[0].options.body.enabled, true);
  assert.equal(messages[0], 'Synchronization enabled.');
  await context.confirmerReconnexionGoogle(button);
  assert.equal(calls[1].url, '/api/calendar/planning/confirm-reconnect');
  assert.equal(calls[1].options.body.sameCalendar, true);
  assert.equal(button.disabled, false);
  await context.changerAgendaGoogle(button);
  assert.equal(calls[2].url, '/api/calendar/planning/change-calendar');
  assert.equal(calls[2].options.body.newCalendar, true);
  assert.equal(button.disabled, false);
});

test('a late Google action cannot alter the next calendar session', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const button = { dataset: { enabled: 'false' }, disabled: false };
  app.window.confirm = () => true;
  let resolveRequest;
  let notifications = 0;
  let reloads = 0;
  const context = {
    window: app.window, calendarRevision: 0, document: { getElementById: () => button },
    planningRequest: () => new Promise(resolve => { resolveRequest = resolve; }),
    chargerParametresGooglePlanning: () => { reloads++; },
    chargerModificationsGoogle: () => { reloads++; },
    showToast: () => { notifications++; }
  };
  const start = page.indexOf('    async function modifierSynchronisationGoogle()');
  const end = page.indexOf('    function decalerCalendrier(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  const action = context.confirmerReconnexionGoogle(button);
  assert.equal(button.disabled, true);
  context.calendarRevision++;
  resolveRequest({});
  await action;
  assert.equal(notifications, 0);
  assert.equal(reloads, 0);
  assert.equal(button.disabled, true);
});

test('appointment and birthday messages translate without altering entered details or unknown errors', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const elements = {};
  const element = id => elements[id] ||= {
    dataset: {}, value: '', textContent: '', handlers: {},
    button: { disabled: false }, querySelector() { return this.button; },
    classList: { contains: () => true },
    addEventListener(type, handler) { this.handlers[type] = handler; },
    reset() { this.resetCount = (this.resetCount || 0) + 1; }
  };
  element('personal-event-title').value = 'Votre réponse';
  element('personal-event-start').value = '2026-03-29T03:30';
  element('personal-event-date').value = '2026-03-29';
  element('personal-event-time').value = '03:30';
  element('personal-event-duration').value = '30';
  element('personal-event-recurrence').value = 'weekly';
  element('birthday-name').value = 'Votre réponse';
  element('birthday-date').value = '1950-02-28';
  let failure;
  const requests = [];
  let refreshes = 0;
  const context = {
    window: app.window, connectedUser: { id: 'senior' }, calendarDate: null, calendarRevision: 0, calendarSessionRevision: 0,
    personalEventDraftRevision: 0, birthdayDraftRevision: 0,
    uncertainPersonalEventDate: '', uncertainPersonalEventActive: false, uncertainBirthday: null,
    actualiserFuseauAgenda() {}, actualiserJourRendezVousSaisi() {}, renderPersonalEventDatePicker() {}, actualiserJourAnniversaire() {},
    document: {
      getElementById: element,
      querySelectorAll: selector => selector.startsWith('#screen-agenda')
        ? Object.values(elements).filter(item => item.dataset.agendaFormTranslation)
        : []
    },
    planningRequest: async (url, options) => {
      requests.push({ url, options });
      if (failure) throw failure;
      return { id: 'saved' };
    },
    chargerCalendrier: () => { refreshes++; }, renderCalendar() {}
  };
  const extract = (start, end) => {
    const from = page.indexOf(start);
    const to = page.indexOf(end, from);
    assert.ok(from >= 0 && to > from);
    return page.slice(from, to);
  };
  vm.runInNewContext(
    extract('    function actualiserLangueAgenda()', '    async function chargerPartagesAgenda(') +
    extract('    function definirMessageFormulaireAgenda(', '    function texteModificationGoogle(') +
    extract("        document.getElementById('personal-event-form').addEventListener", "        document.getElementById('planning-next-day')"),
    context
  );
  const submit = id => element(id).handlers.submit({ preventDefault() {} });
  element('personal-event-description').value = 'Documents à apporter';
  await submit('personal-event-form');
  assert.equal(requests[0].url, '/api/agenda/events');
  assert.equal(requests[0].options.body.title, 'Votre réponse');
  assert.equal(requests[0].options.body.description, 'Documents à apporter');
  assert.equal(requests[0].options.body.start, '2026-03-29T03:30');
  assert.equal(requests[0].options.body.durationMinutes, 30);
  assert.equal(element('personal-event-duration').value, '60');
  assert.equal(requests[0].options.body.recurrence, 'weekly');
  assert.equal(context.calendarDate, '2026-03-29');
  assert.equal(element('personal-event-message').textContent, 'Appointment added.');
  assert.equal(element('agenda-calendar-details').open, true);
  await submit('birthday-form');
  assert.equal(requests[1].options.body.name, 'Votre réponse');
  assert.equal(requests[1].options.body.birthDate, '1950-02-28');
  assert.match(element('birthday-message').textContent, /if the service is available/);
  assert.equal(element('birthday-form').resetCount, 1);
  assert.equal(refreshes, 2);
  app.window.generationLiaisonSetLanguage('fr');
  context.actualiserLangueAgenda();
  assert.equal(element('personal-event-message').textContent, 'Rendez-vous ajouté.');
  assert.match(element('birthday-message').textContent, /si le service est disponible/);
  app.window.generationLiaisonSetLanguage('en');
  failure = new Error('Choisissez une date de naissance valide, pas dans le futur.');
  await submit('birthday-form');
  assert.equal(element('birthday-message').textContent, 'Choose a valid date of birth that is not in the future.');
  assert.equal(element('birthday-form').resetCount, 1);
  failure = new Error('Votre réponse');
  await submit('birthday-form');
  assert.equal(element('birthday-message').textContent, 'Votre réponse');
  app.window.generationLiaisonSetLanguage('fr');
  context.actualiserLangueAgenda();
  assert.equal(element('birthday-message').textContent, 'Votre réponse');
  assert.equal(refreshes, 2);
  element('agenda-calendar-details').open = false;
  element('personal-event-duration').value = '90';
  failure = new Error('Impossible d’enregistrer le rendez-vous.');
  await submit('personal-event-form');
  assert.equal(element('agenda-calendar-details').open, false);
  assert.equal(element('personal-event-duration').value, '90');
  assert.equal(refreshes, 2);
});

test('uncertain appointment creation retains the sent date and draft across language changes', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('fr');
  let confirmed = false;
  app.window.confirm = () => confirmed;
  const elements = {};
  const element = id => elements[id] ||= {
    value: '', dataset: {}, textContent: '', handlers: {}, hidden: true,
    button: { disabled: false }, querySelector() { return this.button; },
    classList: { contains: () => false },
    addEventListener(type, handler) { this.handlers[type] = handler; }, focus() { this.focused = true; }
  };
  element('personal-event-title').value = 'Sortie';
  element('personal-event-date').value = '2027-06-15';
  element('personal-event-start').value = '2027-06-15T14:30';
  element('personal-event-duration').value = '90';
  const pending = [];
  const context = {
    window: app.window, calendarRevision: 0, calendarSessionRevision: 0, personalEventDraftRevision: 0,
    uncertainPersonalEventDate: '', uncertainPersonalEventActive: false, uncertainBirthday: null, connectedUser: { id: 'one' },
    dateSortieValide: date => /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(new Date(`${date}T00:00:00Z`).getTime()) && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date,
    document: { getElementById: element },
    planningRequest(url, options) {
      options.onSent();
      return new Promise((resolve, reject) => pending.push({ resolve, reject, body: options.body }));
    },
    calendarView: 'week', calendarDate: '2027-01-01',
    chargerCalendrier() { context.refreshes = (context.refreshes || 0) + 1; }
  };
  const extract = (start, end) => page.slice(page.indexOf(start), page.indexOf(end, page.indexOf(start)));
  vm.runInNewContext(
    extract('    function actualiserLangueAgenda()', '    function reinitialiserCalendrier(') +
    extract('    function definirMessageFormulaireAgenda(', '    function texteModificationGoogle(') +
    extract("        document.getElementById('personal-event-form').addEventListener", "        document.getElementById('planning-next-day')"),
    context
  );
  const submit = () => element('personal-event-form').handlers.submit({ preventDefault() {} });
  const sent = submit();
  element('personal-event-date').value = '2027-07-20';
  element('personal-event-title').value = 'Brouillon modifié';
  pending[0].reject(new Error('Network lost'));
  await sent;
  assert.equal(pending[0].body.start, '2027-06-15T14:30');
  assert.equal(element('personal-event-duration').value, '90');
  assert.equal(element('personal-event-title').value, 'Brouillon modifié');
  assert.match(element('personal-event-message').textContent, /15 Juin 2027.*avant de réessayer/);
  assert.equal(element('personal-event-view-date').hidden, false);
  element('personal-event-view-date').handlers.click();
  assert.equal(context.calendarDate, '2027-06-15');
  assert.equal(context.calendarView, 'week');
  assert.equal(element('calendar-title').focused, true);
  assert.equal(context.refreshes, 1);
  assert.equal(pending.length, 1);
  await submit();
  assert.equal(pending.length, 1);
  assert.match(element('personal-event-message').textContent, /15 Juin 2027/);
  assert.equal(element('personal-event-title').value, 'Brouillon modifié');
  app.window.generationLiaisonSetLanguage('en');
  context.actualiserLangueAgenda();
  assert.match(element('personal-event-message').textContent, /June 15, 2027 before trying again/);
  confirmed = true;
  element('personal-event-start').value = '2027-07-20T14:30';
  const rejected = submit();
  assert.match(element('personal-event-message').textContent, /Saving.*June 15, 2027/);
  app.window.generationLiaisonSetLanguage('fr');
  context.actualiserLangueAgenda();
  assert.match(element('personal-event-message').textContent, /Enregistrement en cours.*15 Juin 2027/);
  app.window.generationLiaisonSetLanguage('en');
  context.actualiserLangueAgenda();
  pending[1].reject(Object.assign(new Error('Bad request'), { status: 400 }));
  await rejected;
  assert.match(element('personal-event-message').textContent, /could not be confirmed/);
  const serverError = submit();
  pending[2].reject(Object.assign(new Error(), { status: 503 }));
  await serverError;
  assert.match(element('personal-event-message').textContent, /July 20, 2027/);
  for (const status of [408, 429]) {
    const retry = submit();
    pending.at(-1).reject(Object.assign(new Error('Retry later'), { status }));
    await retry;
    assert.match(element('personal-event-message').textContent, /could not be confirmed.*July 20, 2027/);
  }
  element('personal-event-start').value = '2027-02-30T14:30';
  const invalidDate = submit();
  pending.at(-1).reject(new Error('Network lost'));
  await invalidDate;
  assert.equal(element('personal-event-view-date').hidden, true);
  assert.match(element('personal-event-message').textContent, /Check the calendar before trying again/);
  assert.equal(context.uncertainPersonalEventActive, true);
  element('calendar-title').dataset.agendaFormTranslation = 'Agenda';
  element('calendar-title').textContent = 'Agenda';
  app.window.generationLiaisonSetLanguage('en');
  context.actualiserLangueAgenda();
  assert.equal(element('calendar-title').textContent, 'Calendar');
  element('personal-event-start').value = '2027-07-20T14:30';
  const stale = submit();
  context.calendarSessionRevision++;
  element('personal-event-message').textContent = 'New session';
  pending.at(-1).reject(new Error('old'));
  await stale;
  assert.equal(element('personal-event-message').textContent, 'New session');
  element('personal-event-form').button.disabled = false;
  element('personal-event-date').value = '';
  await submit();
  assert.match(element('personal-event-message').textContent, /could not be confirmed/);
  assert.equal(pending.length, 7);
});

test('uncertain birthday creation retains submitted details, translates and requires confirmation', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('fr');
  const elements = {};
  const element = id => elements[id] ||= {
    value: '', dataset: {}, textContent: '', handlers: {},
    button: { disabled: false }, querySelector() { return this.button; },
    classList: { contains: () => false },
    addEventListener(type, handler) { this.handlers[type] = handler; }
  };
  element('birthday-name').value = '<Alice {date}>';
  element('birthday-date').value = '2000-02-29';
  let confirmed = false;
  let question;
  app.window.confirm = text => { question = text; return confirmed; };
  const requests = [];
  let send = true;
  const context = {
    window: app.window, connectedUser: { id: 'one' }, calendarRevision: 0, calendarSessionRevision: 0, birthdayDraftRevision: 0,
    uncertainBirthday: null, uncertainPersonalEventActive: false,
    document: { getElementById: element },
    dateSortieValide: date => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(new Date(`${date}T00:00:00Z`).getTime()) && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date,
    planningRequest(url, options) {
      if (send) options.onSent();
      return new Promise((resolve, reject) => requests.push({ resolve, reject, body: options.body }));
    },
    chargerCalendrier() { throw new Error('Uncertain results must not reload the calendar'); }
  };
  const extract = (start, end) => page.slice(page.indexOf(start), page.indexOf(end, page.indexOf(start)));
  vm.runInNewContext(
    extract('    function actualiserLangueAgenda()', '    function reinitialiserCalendrier(') +
    extract('    function definirMessageFormulaireAgenda(', '    function texteModificationGoogle(') +
    extract("        document.getElementById('birthday-form').addEventListener", "        document.getElementById('planning-next-day')"),
    context
  );
  const submit = () => element('birthday-form').handlers.submit({ preventDefault() {} });
  let pending = submit();
  await submit();
  assert.equal(requests.length, 1);
  element('birthday-name').value = 'Bob';
  element('birthday-date').value = '2001-01-01';
  context.calendarRevision++;
  requests[0].reject(new Error('Connection interrupted'));
  await pending;
  assert.match(element('birthday-message').textContent, /<Alice \{date\}>.*29 Février 2000.*cette année/);
  assert.equal(element('birthday-name').value, 'Bob');
  assert.equal(element('birthday-date').value, '2001-01-01');
  await submit();
  assert.match(question, /vérifié l’agenda/);
  assert.equal(requests.length, 1);
  assert.match(element('birthday-message').textContent, /<Alice \{date\}>/);
  app.window.generationLiaisonSetLanguage('en');
  context.actualiserLangueAgenda();
  assert.match(element('birthday-message').textContent, /<Alice \{date\}>.*February 29, 2000.*this year/);
  confirmed = true;
  pending = submit();
  assert.match(element('birthday-message').textContent, /Saving.*Alice.*February 29, 2000/);
  app.window.generationLiaisonSetLanguage('fr');
  context.actualiserLangueAgenda();
  assert.match(element('birthday-message').textContent, /Enregistrement en cours.*Alice.*29 Février 2000/);
  app.window.generationLiaisonSetLanguage('en');
  context.actualiserLangueAgenda();
  requests[1].reject(Object.assign(new Error('Bad request'), { status: 400 }));
  await pending;
  assert.equal(context.uncertainBirthday.name, '<Alice {date}>');
  assert.match(element('birthday-message').textContent, /could not be confirmed/);
  pending = submit();
  requests[2].reject(Object.assign(new Error('Server error'), { status: 503 }));
  await pending;
  assert.match(element('birthday-message').textContent, /Bob.*January 1, 2001.*could not be confirmed/);
  for (const status of [408, 429]) {
    pending = submit();
    requests.at(-1).reject(Object.assign(new Error('Retry later'), { status }));
    await pending;
    assert.match(element('birthday-message').textContent, /Bob.*January 1, 2001.*could not be confirmed/);
  }
  pending = submit();
  context.calendarSessionRevision++;
  context.uncertainBirthday = null;
  element('birthday-message').textContent = 'New session';
  requests.at(-1).reject(new Error('Old session'));
  await pending;
  assert.equal(element('birthday-message').textContent, 'New session');
  assert.equal(context.uncertainBirthday, null);
  element('birthday-form').button.disabled = false;
  send = false;
  pending = submit();
  requests.at(-1).reject(new Error('Before sending'));
  await pending;
  assert.equal(context.uncertainBirthday, null);
  assert.equal(element('birthday-message').textContent, 'Before sending');
});

test('administrator dashboard refresh warning is translated', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  assert.equal(translate('Le tableau de bord n’a pas pu être actualisé. Utilisez Actualiser pour vérifier la liste.'),
    'The dashboard could not be refreshed. Use Refresh to check the list.');
});

test('uncertain administrator care visit messages are translated', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  assert.equal(translate('La création précédente n’a pas été confirmée. Avez-vous actualisé et vérifié la liste avant de continuer ?'),
    'The previous creation could not be confirmed. Have you refreshed and checked the list before continuing?');
  assert.equal(translate('La création du rendez-vous pour {recipient} avec {professional}, le {date}, n’a pas pu être confirmée. Utilisez Actualiser pour vérifier la liste avant de réessayer.'),
    'The appointment creation for {recipient} with {professional} on {date} could not be confirmed. Use Refresh to check the list before trying again.');
});

test('administrator care visit conflict and availability messages are translated', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  assert.equal(translate('Rendez-vous modifié depuis votre saisie : {date}, {professional}, {status}. Vérifiez vos modifications avant de les enregistrer.'),
    'The appointment has changed since you began editing: {date}, {professional}, {status}. Check your changes before saving.');
  assert.equal(translate('Ce rendez-vous a changé depuis votre saisie : {date} · {professional} · {status}. Voulez-vous quand même enregistrer vos modifications ?'),
    'The appointment has changed since you began editing: {date} · {professional} · {status}. Save your changes anyway?');
  assert.equal(translate('L’intervenant choisi n’est plus disponible. Choisissez un autre intervenant.'),
    'The selected professional is no longer available. Choose another professional.');
});

test('uncertain service and care update warnings translate', () => {
  const translate = setup('en').window.generationLiaisonTranslate;
  assert.equal(translate('La modification du rendez-vous de {recipient} avec {professional}, prévue le {date}, n’a pas pu être confirmée. Actualisez et vérifiez la liste avant de réessayer.'),
    'The change to the appointment for {recipient} with {professional} on {date} could not be confirmed. Refresh and check the list before trying again.');
  assert.equal(translate('Le changement de statut du rendez-vous de {name}, prévu le {date}, vers « {status} » n’a pas pu être confirmé. Actualisez et vérifiez la liste avant de réessayer.'),
    'The status change for {name}’s appointment on {date} to “{status}” could not be confirmed. Refresh and check the list before trying again.');
});

test('incomplete creation responses preserve drafts and remain uncertain', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  for (const prefix of ['personal-event', 'birthday']) {
    for (const result of [undefined, null, {}, { id: 12 }, { id: '' }, { id: '   ' }]) {
      const app = setup('en');
      const elements = {};
      const element = id => elements[id] ||= {
        value: '', dataset: {}, hidden: false, textContent: '', handlers: {},
        button: { disabled: false }, querySelector() { return this.button; },
        addEventListener(type, handler) { this.handlers[type] = handler; },
        reset() { assert.fail('Unconfirmed response must not reset the draft'); }
      };
      element('personal-event-title').value = 'Draft';
      element('personal-event-date').value = '2027-06-06';
      element('personal-event-start').value = '2027-06-06T10:00';
      element('birthday-name').value = 'Alice';
      element('birthday-date').value = '2000-02-29';
      const context = {
        window: app.window, document: { getElementById: element }, connectedUser: null,
        calendarRevision: 0, calendarSessionRevision: 0, personalEventDraftRevision: 0, birthdayDraftRevision: 0,
        uncertainPersonalEventDate: '', uncertainPersonalEventActive: false, uncertainBirthday: null,
        dateSortieValide: () => true,
        planningRequest: async (url, options) => { options.onSent(); return result; },
        chargerCalendrier() { assert.fail('Unconfirmed response must not refresh'); }
      };
      const extract = (start, end) => page.slice(page.indexOf(start), page.indexOf(end, page.indexOf(start)));
      vm.runInNewContext(
        extract('    function definirMessageFormulaireAgenda(', '    function texteModificationGoogle(') +
        extract("        document.getElementById('personal-event-form').addEventListener", "        document.getElementById('planning-next-day')"), context);
      await element(`${prefix}-form`).handlers.submit({ preventDefault() {} });
      assert.equal(element('personal-event-title').value, 'Draft');
      assert.equal(element('birthday-name').value, 'Alice');
      assert.match(element(`${prefix}-message`).textContent, /could not be confirmed/);
      assert.equal(element(`${prefix}-form`).button.disabled, false);
    }
  }
});

test('changing caregiver context preserves pending personal form results without reloading the new calendar', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  for (const outcome of ['appointment saved', 'appointment uncertain', 'birthday saved', 'birthday error']) {
    const app = setup('en');
    const elements = {};
    const element = id => elements[id] ||= {
      value: '', dataset: {}, hidden: false, textContent: '', handlers: {},
      button: { disabled: false }, querySelector() { return this.button; },
      addEventListener(type, handler) { this.handlers[type] = handler; },
      replaceChildren() {}, reset() { this.resetCount = (this.resetCount || 0) + 1; }
    };
    element('personal-event-title').value = 'Appointment';
    element('personal-event-date').value = '2027-06-06';
    element('personal-event-start').value = '2027-06-06T10:00';
    element('personal-event-duration').value = '60';
    element('birthday-name').value = 'Alice';
    element('birthday-date').value = '1950-02-28';
    const requests = [];
    const context = {
      window: app.window, document: { getElementById: element },
      connectedUser: { id: 'caregiver' }, calendarDate: '2027-01-01',
      calendarRevision: 0, calendarSessionRevision: 0, personalEventDraftRevision: 0, birthdayDraftRevision: 0,
      calendarLoadId: 0, calendarRequestsLoadId: 0, calendarSettingsLoadId: 0, calendarEvents: [],
      calendarPendingDeletions: new Map(), calendarUncertainDeletions: new Map(), uncertainPersonalEventDate: '', uncertainPersonalEventActive: false, uncertainBirthday: null,
      dateSortieValide: date => ['2027-06-06', '1950-02-28'].includes(date),
      planningRequest(url, options) {
        options.onSent?.();
        return new Promise((resolve, reject) => requests.push({ resolve, reject }));
      },
      chargerCalendrier() { throw new Error('The previous calendar context must not reload'); },
      actualiserJourAnniversaire() {}
    };
    const extract = (start, end) => page.slice(page.indexOf(start), page.indexOf(end, page.indexOf(start)));
    vm.runInNewContext(
      extract('    function reinitialiserCalendrier(', '    function reinitialiserPartagesAgenda()') +
      extract('    function definirMessageFormulaireAgenda(', '    function texteModificationGoogle(') +
      extract("        document.getElementById('personal-event-form').addEventListener", "        document.getElementById('planning-next-day')"),
      context
    );
    const form = element(outcome.startsWith('birthday') ? 'birthday-form' : 'personal-event-form');
    const submit = () => form.handlers.submit({ preventDefault() {} });
    const pending = submit();
    context.reinitialiserCalendrier();
    context.calendarDate = '2030-01-01';
    assert.equal(form.button.disabled, true, outcome);
    await submit();
    assert.equal(requests.length, 1, outcome);
    if (outcome.endsWith('uncertain') || outcome.endsWith('error')) requests[0].reject(new Error('Connection interrupted'));
    else requests[0].resolve({ id: 'saved' });
    await pending;
    assert.equal(form.button.disabled, false, outcome);
    assert.equal(context.calendarDate, '2030-01-01', outcome);
    assert.notEqual(element('agenda-calendar-details').open, true, outcome);
    if (outcome === 'appointment uncertain') {
      assert.equal(context.uncertainPersonalEventActive, true);
      assert.equal(context.uncertainPersonalEventDate, '2027-06-06');
      assert.equal(element('personal-event-title').value, 'Appointment');
    } else if (outcome === 'appointment saved') {
      assert.equal(element('personal-event-message').textContent, 'Appointment added.');
    } else if (outcome === 'birthday saved') {
      assert.match(element('birthday-message').textContent, /birthday/i);
      assert.equal(form.resetCount, 1);
    } else {
      assert.match(element('birthday-message').textContent, /Alice.*February 28, 1950.*could not be confirmed/);
    }
  }
});

test('late appointment and birthday submissions cannot update another calendar session', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const elements = {};
  const element = id => elements[id] ||= {
    value: '', dataset: {}, textContent: '', handlers: {},
    button: { disabled: false }, querySelector() { return this.button; },
    addEventListener(type, handler) { this.handlers[type] = handler; },
    reset() { throw new Error('The previous session must not reset the new form'); }
  };
  element('personal-event-start').value = '2026-03-29T03:30';
  element('personal-event-date').value = '2026-03-29';
  element('personal-event-time').value = '03:30';
  let finishRequest;
  let refreshes = 0;
  const context = {
    calendarRevision: 0, calendarSessionRevision: 0, calendarDate: 'new-session',
    personalEventDraftRevision: 0, birthdayDraftRevision: 0, uncertainPersonalEventActive: false, uncertainBirthday: null,
    connectedUser: null,
    document: { getElementById: element },
    planningRequest: () => new Promise(resolve => { finishRequest = resolve; }),
    chargerCalendrier: () => { refreshes++; },
    definirMessageFormulaireAgenda(target, text) { target.textContent = text; },
    afficherErreurFormulaireAgenda() { throw new Error('Stale error changed the message'); }
  };
  const start = page.indexOf("        document.getElementById('personal-event-form').addEventListener");
  const end = page.indexOf("        document.getElementById('planning-next-day')", start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  for (const id of ['personal-event-form', 'birthday-form']) {
    const pending = element(id).handlers.submit({ preventDefault() {} });
    context.calendarSessionRevision++;
    const message = element(id === 'birthday-form' ? 'birthday-message' : 'personal-event-message');
    message.textContent = 'New session';
    finishRequest({ id: 'saved' });
    await pending;
    assert.equal(message.textContent, 'New session');
  }
  assert.equal(context.calendarDate, 'new-session');
  assert.equal(refreshes, 0);
  assert.notEqual(element('agenda-calendar-details').open, true);
});

test('calendar forms avoid duplicate requests and preserve edits made while saving', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const elements = {};
  const element = id => elements[id] ||= {
    value: '', dataset: {}, textContent: '', handlers: {},
    button: { disabled: false }, querySelector() { return this.button; },
    addEventListener(type, handler) { this.handlers[type] = handler; },
    reset() { this.resetCount = (this.resetCount || 0) + 1; }
  };
  element('personal-event-title').value = 'First title';
  element('personal-event-start').value = '2026-03-29T03:30';
  element('personal-event-date').value = '2026-03-29';
  element('personal-event-time').value = '03:30';
  element('personal-event-duration').value = '30';
  element('personal-event-recurrence').value = 'none';
  element('birthday-name').value = 'Alice';
  element('birthday-date').value = '1950-02-28';
  const pending = [];
  const context = {
    calendarRevision: 0, calendarSessionRevision: 0, calendarDate: '',
    personalEventDraftRevision: 0, birthdayDraftRevision: 0, uncertainPersonalEventActive: false, uncertainBirthday: null,
    connectedUser: { agendaTimeZone: 'America/New_York' },
    document: { getElementById: element },
    planningRequest: (url, options) => new Promise(resolve => { pending.push({ url, options, resolve }); }),
    chargerCalendrier() {}, definirMessageFormulaireAgenda() {}, afficherErreurFormulaireAgenda() {}
  };
  const start = page.indexOf("        document.getElementById('personal-event-form').addEventListener");
  const end = page.indexOf("        document.getElementById('planning-next-day')", start);
  assert.ok(start >= 0 && end > start);
  const birthdayListenersStart = page.indexOf("        document.getElementById('birthday-form').addEventListener('input'");
  vm.runInNewContext(page.slice(birthdayListenersStart, start), context);
  vm.runInNewContext(page.slice(start, end), context);
  const submit = id => element(id).handlers.submit({ preventDefault() {} });
  const appointment = submit('personal-event-form');
  assert.equal(element('personal-event-form').button.disabled, true);
  await submit('personal-event-form');
  assert.equal(pending.length, 1);
  element('personal-event-title').value = 'Next title';
  pending[0].resolve({ id: 'saved' });
  await appointment;
  assert.equal(pending[0].options.body.title, 'First title');
  assert.equal(pending[0].options.body.timeZone, 'America/New_York');
  assert.equal(element('personal-event-title').value, 'Next title');
  assert.equal(element('personal-event-duration').value, '30');
  assert.equal(element('personal-event-form').button.disabled, false);
  element('personal-event-duration').value = '90';
  const updatedDraft = submit('personal-event-form');
  element('personal-event-time').value = '04:30';
  element('personal-event-form').handlers.input();
  element('personal-event-time').value = '03:30';
  pending[1].resolve({ id: 'saved' });
  await updatedDraft;
  assert.equal(element('personal-event-duration').value, '90');
  assert.equal(element('personal-event-title').value, 'Next title');
  const replacedDraft = submit('personal-event-form');
  context.personalEventDraftRevision++;
  pending[2].resolve({ id: 'saved' });
  await replacedDraft;
  assert.equal(element('personal-event-duration').value, '90');
  assert.equal(element('personal-event-title').value, 'Next title');
  const saved = submit('personal-event-form');
  assert.equal(pending[3].options.body.durationMinutes, 90);
  pending[3].resolve({ id: 'saved' });
  await saved;
  assert.equal(element('personal-event-duration').value, '60');
  element('personal-event-title').value = 'Ordinary appointment';
  const ordinary = submit('personal-event-form');
  assert.equal(pending[4].options.body.durationMinutes, 60);
  pending[4].resolve({ id: 'saved' });
  await ordinary;
  const birthday = submit('birthday-form');
  await submit('birthday-form');
  assert.equal(pending.length, 6);
  element('birthday-name').value = 'Bob';
  pending[5].resolve({ id: 'saved' });
  await birthday;
  assert.equal(pending[5].options.body.name, 'Alice');
  assert.equal(element('birthday-name').value, 'Bob');
  assert.equal(element('birthday-form').resetCount, undefined);
  assert.equal(element('birthday-form').button.disabled, false);
  element('birthday-name').value = 'Alice';
  const restored = submit('birthday-form');
  element('birthday-name').value = 'Bob';
  element('birthday-form').handlers.input();
  element('birthday-name').value = 'Alice';
  element('birthday-form').handlers.change();
  pending[6].resolve({ id: 'saved' });
  await restored;
  assert.equal(element('birthday-name').value, 'Alice');
  assert.equal(element('birthday-form').resetCount, undefined);
});

test('English wellbeing loading and empty caregiver states use the selected language', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const node = () => ({
    children: [], append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; }
  });
  const elements = {
    'wellbeing-checkin-status': {}, 'wellbeing-checkin-retry': { hidden: true },
    'wellbeing-checkin-details': {}, 'wellbeing-checkin-form': {},
    'wellbeing-checkin-result': {}, 'wellbeing-aidant-contacts': node()
  };
  let resolveLoad;
  const context = {
    window: app.window, connectedUser: { id: 'alice', role: 'senior' },
    wellbeingLoadedDate: null, wellbeingLoadId: 0,
    document: {
      documentElement: { lang: 'en' },
      getElementById: id => elements[id],
      querySelectorAll: () => []
    },
    dateCheckinBienEtre: () => 'today', reinitialiserHumeurBienEtre() {},
    afficherCheckinBienEtre() {},
    makeTextElement: (tag, text) => ({ tag, textContent: text }),
    planningRequest: url => url === '/api/wellbeing/check-in?language=en'
      ? new Promise(resolve => { resolveLoad = resolve; }) : Promise.resolve({ contacts: [] })
  };
  const start = page.indexOf('    async function chargerCheckinBienEtre()');
  const end = page.indexOf('    async function chargerCheckinsPartages()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  const pending = context.chargerCheckinBienEtre();
  assert.equal(elements['wellbeing-checkin-status'].textContent, 'Loading your wellbeing check-in…');
  resolveLoad({ checkin: null });
  await pending;
  assert.equal(elements['wellbeing-aidant-contacts'].children[0].textContent,
    'No active caregiver contact is registered. You can send your answer without sharing it.');
  context.wellbeingLoadedDate = null;
  context.planningRequest = async () => { throw new Error(); };
  await context.chargerCheckinBienEtre();
  assert.equal(elements['wellbeing-checkin-status'].textContent, 'Unable to load your wellbeing check-in.');
  assert.equal(elements['wellbeing-checkin-retry'].hidden, false);
});

test('English professional registration explains SMS, location and radius errors', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  assert.equal(app.window.generationLiaisonTranslate('Position du domicile enregistrée.'), 'Home location saved.');
  assert.equal(app.window.generationLiaisonTranslate('Position du domicile non enregistrée : relevez-la depuis votre domicile.'),
    'Home location not saved: obtain your location from home.');
  const elements = {};
  const element = id => elements[id] ||= {
    value: '', files: [], checked: false, dataset: {}, attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    getAttribute(name) { return this.attributes[name] ?? null; },
    removeAttribute(name) { delete this.attributes[name]; },
    after() {},
    focus() { this.focused = true; }
  };
  element('reg-role').value = 'pro';
  element('reg-tablet-interest').value = 'none';
  element('reg-postal-address').value = '10 rue des Lilas';
  element('reg-postal-code').value = '75001';
  element('reg-postal-city').value = 'Paris';
  element('reg-postal-country').value = 'France';
  element('reg-agenda-country').value = 'FR';
  element('reg-agenda-timezone').value = 'Europe/Paris';
  element('reg-identity-document').files = [{ type: 'application/pdf', size: 10 }];
  element('reg-kbis-document').files = [{ type: 'application/pdf', size: 10 }];
  element('reg-sms-notifications').checked = true;
  const context = {
    window: app.window, document: { getElementById: element }, registrationHomeCoordinates: null,
    registrationTimezoneCountries: [{ code: 'FR', timeZones: ['Europe/Paris'] }]
  };
  const start = page.indexOf('    async function validerEtapeInscription(step)');
  const end = page.indexOf('    function etapePrecedenteInscription()', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  const checkError = async (field, expected) => {
    const error = await context.validerEtapeInscription(3);
    assert.equal(error.field, field);
    context.afficherErreurEtapeInscription(error);
    assert.equal(element('reg-step-error').textContent, expected);
    assert.equal(element(field).focused, true);
  };
  await checkError('reg-notification-phone', 'To receive SMS messages, enter a number in international format, for example +33612345678.');
  element('reg-notification-phone').value = '+33612345678';
  await checkError('reg-home-city', 'Choose a municipality or obtain your GPS location before creating a professional account.');
  context.registrationHomeCoordinates = { latitude: 48, longitude: 2 };
  element('reg-service-radius').value = '501';
  await checkError('reg-service-radius', 'Choose a radius between 1 and 500 km.');
});

test('English professional location messages preserve locations and report errors', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const elements = {};
  const element = id => elements[id] ||= {
    value: '', hidden: false, listeners: {},
    addEventListener(name, callback) { this.listeners[name] = callback; }
  };
  const toasts = [];
  const context = {
    window: app.window, document: { getElementById: element },
    registrationHomeCoordinates: null, professionalHomeCoordinates: null, professionalLocationRevision: 0,
    communeSearches: { professional: {} },
    connectedUser: { hasHomeLocation: true },
    obtenirPositionActuelle: async () => ({ latitude: 48, longitude: 2, accuracy: 34.6 }),
    choisirCommune: async () => ({ latitude: 48, longitude: 2, name: 'Paris' }),
    showToast: (message, success) => toasts.push({ message, success })
  };
  const positionStart = page.indexOf('    function messagePositionEnregistree(position)');
  const positionEnd = page.indexOf('    async function rechercherCommunes(', positionStart);
  const start = page.indexOf("        document.getElementById('reg-home-location-button').addEventListener");
  const end = page.indexOf("        document.getElementById('professional-location-form').addEventListener", start);
  assert.ok(positionStart >= 0 && positionEnd > positionStart && start >= 0 && end > start);
  vm.runInNewContext(page.slice(positionStart, positionEnd) + page.slice(start, end), context);
  await element('reg-home-location-button').listeners.click();
  assert.equal(element('reg-home-location-status').textContent, 'Location obtained on this device (approximate accuracy: 35 m).');
  assert.equal(context.registrationHomeCoordinates.latitude, 48);
  context.obtenirPositionActuelle = async () => { throw new Error('La localisation GPS n’est pas disponible sur cet appareil.'); };
  await element('reg-home-location-button').listeners.click();
  assert.equal(element('reg-home-location-status').textContent, 'Home location not saved.');
  assert.equal(toasts.at(-1).message, 'GPS location is unavailable on this device.');
  await element('pro-home-location-button').listeners.click();
  assert.equal(element('pro-home-location-status').textContent, 'Your saved location remains unchanged.');
  element('reg-home-city').listeners.input();
  assert.equal(element('reg-home-location-status').textContent, 'Search for and choose a municipality, or use your GPS location.');
  element('reg-city-select').hidden = false;
  await element('reg-city-search').listeners.click();
  assert.equal(element('reg-home-location-status').textContent, 'Approximate centre selected : Paris');
  context.choisirCommune = async () => { throw new Error('Le service de recherche des communes est indisponible.'); };
  await element('reg-city-search').listeners.click();
  assert.equal(element('reg-home-location-status').textContent, 'The municipality search service is unavailable.');
});

test('switching registration language updates the current step without changing the form or focus', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup();
  const elements = {};
  let focusCount = 0;
  const element = id => elements[id] ||= {
    value: '', hidden: false, textContent: '', files: [], dataset: {}, attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    getAttribute(name) { return this.attributes[name] ?? null; },
    removeAttribute(name) { delete this.attributes[name]; },
    after() {},
    focus() { focusCount++; },
    querySelector: () => ({ focus() { focusCount++; } })
  };
  element('reg-role').options = [{ text: 'Senior' }];
  element('reg-role').selectedIndex = 0;
  element('reg-tablet-interest').options = [{ text: 'No' }];
  element('reg-tablet-interest').selectedIndex = 0;
  element('reg-first-name').value = 'Marie';
  element('reg-last-name').value = 'Votre réponse';
  element('reg-email').value = 'marie@example.test';
  element('reg-postal-address').value = '10 rue Exemple';
  element('reg-postal-code').value = '75000';
  element('reg-postal-city').value = 'Paris';
  element('reg-postal-country').value = 'France';
  const file = { name: 'document.pdf' };
  element('reg-identity-document').files = [file];
  const context = { window: app.window, document: { getElementById: element } };
  const start = page.indexOf('    let registrationStep = 1;');
  const end = page.indexOf('    function messageErreurPosition(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  app.window.addEventListener('generationliaisonlanguagechange', context.actualiserTextesEtapeInscription);
  context.afficherEtapeInscription(4);
  const firstFocusCount = focusCount;
  element('reg-step-error').hidden = false;
  app.window.generationLiaisonSetLanguage('en');
  assert.match(element('reg-step-progress').textContent, /^Step 4 of 4/);
  assert.match(element('reg-summary').textContent, /Marie Votre réponse — marie@example\.test/);
  assert.match(element('reg-postal-summary').textContent, /10 rue Exemple, 75000 Paris, France/);
  assert.equal(element('reg-identity-document').files[0], file);
  assert.equal(element('reg-step-error').hidden, false);
  assert.equal(focusCount, firstFocusCount);
  app.window.generationLiaisonSetLanguage('fr');
  assert.match(element('reg-step-progress').textContent, /^Étape 4 sur 4/);
  context.afficherEtapeInscription(3);
  context.afficherErreurEtapeInscription({ message: 'Complétez toute votre adresse postale.', field: 'reg-postal-address' });
  const errorFocusCount = focusCount;
  app.window.generationLiaisonSetLanguage('en');
  assert.equal(element('reg-step-error').textContent, 'Complete your full postal address.');
  assert.equal(focusCount, errorFocusCount);
  app.window.generationLiaisonSetLanguage('fr');
  assert.equal(element('reg-step-error').textContent, 'Complétez toute votre adresse postale.');
  element('reg-step-error').textContent = 'Message remplacé';
  app.window.generationLiaisonSetLanguage('en');
  assert.equal(element('reg-step-error').textContent, 'Message remplacé');
  context.afficherEtapeInscription(4);
  app.window.generationLiaisonSetLanguage('fr');
  assert.equal(element('reg-step-error').hidden, true);
  assert.match(page, /addEventListener\('generationliaisonlanguagechange', actualiserTextesEtapeInscription\)/);
});

test('switching languages does not replace content or attributes updated by the application', () => {
  const app = setup();
  app.nodes[1].textContent = 'Message envoyé.';
  app.attributes.set('aria-label', 'Destinataire choisi');
  app.window.generationLiaisonSetLanguage('en');
  assert.equal(app.nodes[1].textContent, 'Message envoyé.');
  assert.equal(app.attributes.get('aria-label'), 'Destinataire choisi');
  app.window.generationLiaisonSetLanguage('fr');
  assert.equal(app.nodes[1].textContent, 'Message envoyé.');
  assert.equal(app.attributes.get('aria-label'), 'Destinataire choisi');
});

test('visit progress translates labels without changing personal notes', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const app = setup('en');
  const element = () => ({
    children: [], append(...children) { this.children.push(...children); }
  });

  const context = {
    window: app.window,
    document: { createElement: element },
    formatDateTime: value => value
  };
  const start = page.indexOf('    function stageLabel(stage)');
  const end = page.indexOf('    function ', page.indexOf('    function renderVisitProgress(', start) + 10);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(page.slice(start, end), context);
  const container = element();
  const note = 'Votre réponse : Marie';
  context.renderVisitProgress(container, [{ type: 'arrived', createdAt: '10:00', note }]);
  assert.equal(container.children[0].children[0].textContent, 'Arrival reported · 10:00');
  assert.equal(container.children[0].children[2].textContent, note);
  assert.match(app.window.generationLiaisonTranslate('Cette note est visible des aidants autorisés. N’indiquez aucune donnée personnelle ou de santé.'), /Do not include any personal or health information/);
  assert.match(app.window.generationLiaisonTranslate(' Partager cette note avec mes collègues autorisés. Je confirme qu’elle ne contient aucune donnée personnelle ou de santé.'), /^ Share this note/);
  app.window.generationLiaisonSetLanguage('fr');
  assert.equal(context.stageLabel('arrived'), 'Arrivée signalée');
  assert.equal(container.children[0].children[2].textContent, note);
});

test('draft sales terms translate completely and retain the French version', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'cgv.html'), 'utf8');
  assert.match(html, /<script src="\/language\.js" defer><\/script>/);
  assert.match(html, /Numéro SIRET : <strong>133 545 038 00019<\/strong>/);
  const body = html.match(/<body>([\s\S]*?)<\/body>/)[1];
  const unchanged = new Set(['← Génération Liaison', 'GENERATION LIAISON', 'mail@generation-liaison.fr', 'CM2C', 'www.cm2c.net', 'M. Pina Pierre', '2632 route de l’Église de Fromentas, 32290 Aignan', '133 545 038', '133 545 038 00019', 'FR03133545038', 'R.C.S. Auch', 'FR3201.133545038', '.', ';']);
  const texts = body.split(/<[^>]*>/).map(text => text.trim()).filter(text => text && !unchanged.has(text));
  const app = setup('en', texts);
  for (let i = 0; i < texts.length; i++) {
    assert.notEqual(app.nodes[i].textContent, texts[i], `Untranslated sales terms: ${texts[i]}`);
  }
  assert.match(app.nodes.map(node => node.textContent).join(' '), /consumer mediator CM2C free of charge/);
  assert.match(app.nodes.map(node => node.textContent).join(' '), /do not limit the customer’s legal rights/);
  assert.match(app.nodes.map(node => node.textContent).join(' '), /single-member simplified joint-stock company \(SASU\)/);
  assert.match(app.nodes.map(node => node.textContent).join(' '), /€29.90 including tax.*€9 including tax.*€38.90 including tax.*12-month commitment.*€299 including tax/);
  app.window.generationLiaisonSetLanguage('fr');
  assert.deepEqual(app.nodes.map(node => node.textContent), texts);
});

test('draft terms of use translate completely and preserve safety limitations', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'cgu.html'), 'utf8');
  assert.match(html, /<script src="\/language\.js" defer><\/script>/);
  assert.match(html, /Numéro SIRET : <strong>133 545 038 00019<\/strong>/);
  const body = html.match(/<body>([\s\S]*?)<\/body>/)[1];
  const unchanged = new Set(['← Génération Liaison', 'GENERATION LIAISON', 'mail@generation-liaison.fr', 'M. Pina Pierre', '2632 route de l’Église de Fromentas, 32290 Aignan', '133 545 038', '133 545 038 00019', 'R.C.S. Auch', 'FR3201.133545038', '.', ';']);
  const texts = body.split(/<[^>]*>/).map(text => text.trim()).filter(text => text && !unchanged.has(text));
  const app = setup('en', texts);
  for (let i = 0; i < texts.length; i++) {
    assert.notEqual(app.nodes[i].textContent, texts[i], `Untranslated terms of use: ${texts[i]}`);
  }
  const english = app.nodes.map(node => node.textContent).join(' ');
  assert.match(english, /To be validated before publication as a contractual document/);
  assert.match(english, /single-member simplified joint-stock company \(SASU\)/);
  assert.match(english, /no call is initiated in that case/);
  assert.match(english, /senior must still initiate the call/);
  assert.match(english, /Do not rely on this detection to obtain help/);
  app.window.generationLiaisonSetLanguage('fr');
  assert.deepEqual(app.nodes.map(node => node.textContent), texts);
});

test('privacy policy translates completely and preserves important safeguards', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'privacy-policy.html'), 'utf8');
  assert.match(html, /<script src="\/language\.js" defer><\/script>/);
  const body = html.match(/<body>([\s\S]*?)<\/body>/)[1];
  const unchanged = new Set(['G', 'Génération Liaison', 'mail@generation-liaison.fr', '.', '8. Contact']);
  const texts = body.split(/<[^>]*>/).map(text => text.trim()).filter(text => text && !unchanged.has(text));
  const app = setup('en', texts);
  for (let i = 0; i < texts.length; i++) {
    assert.notEqual(app.nodes[i].textContent, texts[i], `Untranslated privacy policy: ${texts[i]}`);
  }
  const english = app.nodes.map(node => node.textContent).join(' ');
  assert.match(english, /Last updated: December 25, 2026/);
  assert.doesNotMatch(english, /provisional.*legal professional/i);
  assert.match(english, /without an automatic call/);
  assert.match(english, /does not itself contact emergency services/);
  assert.match(english, /at most 30 days/);
  assert.match(english, /only with your consent/);
  assert.match(english, /up to the last two messages from the conversation/i);
  assert.match(english, /only the current message is sent to OpenAI by default/i);
  app.window.generationLiaisonSetLanguage('fr');
  assert.deepEqual(app.nodes.map(node => node.textContent), texts);
});

test('family journal translates roles while preserving the author name', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'app-mobile.html'), 'utf8');
  const start = page.indexOf('    function auteurAvecRole(');
  const end = page.indexOf('    async function chargerJournalQuotidien(', start);
  assert.ok(start >= 0 && end > start);
  const app = setup('en');
  const context = { window: app.window };
  vm.runInNewContext(page.slice(start, end), context);
  assert.equal(context.auteurAvecRole('aidant', 'Votre réponse'), '👨‍👩‍👧‍👦 Family · Votre réponse');
  assert.equal(context.auteurAvecRole('pro', 'Marie'), '🩺 Care professional · Marie');
  assert.equal(app.window.generationLiaisonTranslate('Photo partagée par {name}').replace('{name}', 'Votre réponse'), 'Photo shared by Votre réponse');
  app.window.generationLiaisonSetLanguage('fr');
  assert.equal(context.auteurAvecRole('aidant', 'Votre réponse'), '👨‍👩‍👧‍👦 Famille · Votre réponse');
});

test('known safety and session messages translate without changing unknown server details', () => {
  const app = setup('en');
  const original = 'Votre session a expiré. Reconnectez-vous.';
  const error = new Error(original);
  assert.equal(app.window.generationLiaisonTranslate(error.message), 'Your session has expired. Sign in again.');
  assert.equal(error.message, original);
  assert.equal(app.window.generationLiaisonTranslateError('', 'Session expirée. Connectez-vous à nouveau.'),
    'Your session has expired. Please sign in again.');
  assert.equal(app.window.generationLiaisonTranslateError('', 'Impossible de vérifier la tutelle.'),
    'Unable to verify the legal guardian.');
  assert.equal(app.window.generationLiaisonTranslate('Choisissez le 18 ou le 112.'), 'Choose 18 or 112.');
  assert.equal(app.window.generationLiaisonTranslate('Détail du serveur : Votre réponse'), 'Détail du serveur : Votre réponse');
  assert.equal(app.window.generationLiaisonTranslateError('Votre réponse'), 'Votre réponse');
  app.window.generationLiaisonSetLanguage('fr');
  assert.equal(app.window.generationLiaisonTranslate(error.message), original);
});

test('appointment reminder choices and notification errors translate to English', () => {
  const app = setup('en');
  for (const [original, translated] of [
    ['Rappel avant le rendez-vous', 'Reminder before the appointment'],
    ['Aucun rappel', 'No reminder'],
    ['1 heure avant', '1 hour before'],
    ['2 heures avant', '2 hours before'],
    ['8 heures avant', '8 hours before'],
    ['12 heures avant', '12 hours before'],
    ['24 heures avant', '24 hours before']
  ]) {
    assert.equal(app.window.generationLiaisonTranslate(original), translated);
  }
  assert.equal(app.window.generationLiaisonTranslateError('Choisissez un délai de rappel valide.'), 'Choose a valid reminder time.');
  assert.equal(app.window.generationLiaisonTranslateError('Impossible de fermer cette notification.'), 'Unable to dismiss this notification.');
});

test('fixed server error responses have English translations', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const errors = [
    ...[...server.matchAll(/\berror:\s*'([^'\n]+)'/g)].map(match => match[1]),
    ...[...server.matchAll(/sendApiError\(res,\s*error,\s*'([^'\n]+)'/g)].map(match => match[1]),
    ...[...server.matchAll(/new AuthError\(\d+,\s*'([^'\n]+)'/g)].map(match => match[1])
  ];
  errors.push(
    'Impossible de gérer : tâches partagées.',
    'Impossible de gérer : contacts utiles.',
    'Impossible de gérer : annuaire partagé.'
  );
  assert.ok(errors.length > 300);
  const app = setup('en');
  for (const error of new Set(errors)) {
    assert.notEqual(app.window.generationLiaisonTranslateError(error), error, `Untranslated server error: ${error}`);
  }
});

test('dynamic shared-resource errors translate only known resource names', () => {
  const app = setup('en');
  for (const [message, expected] of [
    ['Impossible de gérer : tâches partagées.', 'Unable to manage shared tasks.'],
    ['Impossible de gérer : contacts utiles.', 'Unable to manage key contacts.'],
    ['Impossible de gérer : annuaire partagé.', 'Unable to manage the shared directory.']
  ]) {
    assert.equal(app.window.generationLiaisonTranslateError(message), expected);
  }
  assert.equal(app.window.generationLiaisonTranslateError('Impossible de gérer : autre ressource.'),
    'Impossible de gérer : autre ressource.');
});

test('dynamic validation errors translate the message and preserve unknown field labels', () => {
  const app = setup('en');
  assert.equal(app.window.generationLiaisonTranslateError(
    'Vérifiez le champ « Champ personnalisé XQZ » (maximum 120 caractères).'
  ), 'Check the “Champ personnalisé XQZ” field (maximum 120 characters).');
  assert.equal(app.window.generationLiaisonTranslateError(
    'Le champ « Champ personnalisé XQZ » est trop long.'
  ), 'The “Champ personnalisé XQZ” field is too long.');
  assert.equal(app.window.generationLiaisonTranslateError(
    'Vérifiez le champ « Champ personnalisé XQZ ».'
  ), 'Check the “Champ personnalisé XQZ” field.');
});

test('secondary page and push errors translate to English', () => {
  const app = setup('en');
  for (const [message, expected] of [
    ['Ce compte n’est pas autorisé à accéder à l’administration.', 'This account is not authorized to access administration.'],
    ['Le code secret doit contenir au moins 32 caractères.', 'The secret code must contain at least 32 characters.'],
    ['Une erreur est survenue.', 'An error occurred.'],
    ['Téléchargement impossible.', 'Download failed.'],
    ['Vérification du compte impossible.', 'Unable to verify the account.'],
    ['Impossible de charger les menus.', 'Unable to load the menus.'],
    ['Impossible d’envoyer la commande.', 'Unable to send the order.'],
    ['Erreur historique.', 'Unable to load history.'],
    ['Erreur menus.', 'Unable to load the menus.'],
    ['Autorisez les notifications dans les réglages de votre appareil.', 'Allow notifications in your device settings.'],
    ['Le service push n’a pas répondu.', 'The push service did not respond.'],
    ['Échec de l’inscription aux notifications push.', 'Unable to register for push notifications.']
  ]) {
    assert.equal(app.window.generationLiaisonTranslateError(message), expected);
  }
});

test('caregiver and professional live status text translates to English', () => {
  const app = setup('en');
  for (const [message, expected] of [
    ["Aucun événement aujourd'hui.", 'No events today.'],
    ['Soignant', 'Care worker'],
    ['Famille', 'Family'],
    ['Médical', 'Medical'],
    ['Traditionnel', 'Traditional'],
    ['Plaisir', 'Treat'],
    ["La reconnaissance vocale n'est pas supportée sur ce navigateur. Utilisez Google Chrome ou Edge.",
      'Speech recognition is not supported in this browser. Use Google Chrome or Edge.'],
    ['🎙️ Écoute en cours... Parlez maintenant.', '🎙️ Listening... Speak now.'],
    ['⏸️ Dictée en pause.', '⏸️ Dictation paused.'],
    ["Veuillez dicter ou écrire une note avant d'envoyer.", 'Please dictate or write a note before sending.'],
    ['✅ Note transmise avec succès à la famille !', '✅ Note sent successfully to the family!'],
    ["❌ Erreur lors de l'envoi.", '❌ Error while sending.'],
    ['❌ Connexion serveur perdue.', '❌ Server connection lost.'],
    ['🛒 Commande envoyée au prestataire !', '🛒 Order sent to the provider!']
  ]) {
    assert.equal(app.window.generationLiaisonTranslate(message), expected);
  }
});
