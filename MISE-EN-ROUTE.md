# Mise en route du site de l'ANA

Faites les étapes dans l'ordre. Comptez environ 45 minutes.

---

## Étape 1 – Firebase : activer la connexion des organisateurs

1. Dans la console Firebase, menu de gauche, cliquez sur **Authentication** (rubrique « Créer » ou « Build »), puis sur **Commencer**.
2. Dans l'onglet **Sign-in method**, choisissez **E-mail/Mot de passe**, activez le **premier** interrupteur seulement, puis cliquez sur **Enregistrer**.
3. Dans l'onglet **Users**, cliquez sur **Ajouter un utilisateur** :
   - E-mail : l'adresse de la personne qui sera le **premier administrateur** (par exemple Nelson) ;
   - Mot de passe : **au moins 12 caractères**, à garder pour soi.
4. Dans l'onglet **Templates**, cliquez sur le crayon puis sur **Langue du modèle** et choisissez **français**. Ce réglage sert aux e-mails « mot de passe oublié ».
5. Récupérez la **clé API Web**. Cliquez sur ⚙️ puis **Paramètres du projet**, onglet **Général**, et copiez la ligne **Clé API Web** (elle commence par `AIza…`). Cette clé n'est pas secrète, mais elle reste indispensable.

## Étape 2 – Vercel : ajouter 4 réglages

Dans Vercel, ouvrez **Settings** puis **Environment Variables** et ajoutez ces variables :

| Key | Value |
|---|---|
| `FIREBASE_WEB_API_KEY` | la clé `AIza…` copiée à l'étape 1 |
| `ADMIN_INITIAL_EMAIL` | l'e-mail du premier administrateur (le même qu'à l'étape 1) |
| `CRON_SECRET` | une suite d'au moins 40 caractères au hasard (lettres et chiffres, **sans espace**). Gardez-la de côté pour l'étape 5. |
| `SITE_URL` | `https://site-asso-ana.vercel.app` (vous la remplacerez par votre nom de domaine le jour venu) |

## Étape 3 – GitHub : envoyer les fichiers

Décompressez le zip. Dans GitHub, faites **Add file** puis **Upload files**, puis glissez **tout le contenu** : les dossiers `app`, `lib` et `public`, et les fichiers `package.json`, `next.config.mjs`, `vercel.json`, `README.md` et `MISE-EN-ROUTE.md`. Terminez par **Commit changes**.

Attendez que le déploiement Vercel affiche un point vert, puis ouvrez `/api/sante`.

## Étape 4 – Première connexion à l'espace organisateurs

1. Ouvrez **https://site-asso-ana.vercel.app/organisateurs**.
2. Connectez-vous avec l'e-mail et le mot de passe de l'étape 1. Vous devenez automatiquement **administrateur**.
3. Ouvrez **Paramètres**, puis **Comptes organisateurs**, et cliquez sur **+ Ajouter un organisateur** pour chaque membre de l'équipe (Laura, Raphaël, Nicolas, Hervé…). Chacun reçoit un e-mail de Firebase pour choisir son mot de passe ; pensez à leur dire de regarder dans leurs spams.
4. Toujours dans **Paramètres**, vérifiez les règles : délai de 4 h, seuils de 3 et 4 absences, conservation de 36 mois.

## Étape 5 – Envois automatiques (cron-job.org, gratuit)

Les rappels, les questionnaires et la purge RGPD ont besoin qu'un service « réveille » le site toutes les 15 minutes.

1. Créez un compte gratuit sur **cron-job.org**.
2. Cliquez sur **Create cronjob** et remplissez :
   - URL : `https://site-asso-ana.vercel.app/api/taches`
   - Execution schedule : **Every 15 minutes**
   - Onglet **Advanced**, rubrique **Headers** : ajoutez un en-tête nommé `Authorization` avec la valeur `Bearer ` (le mot Bearer suivi d'**un espace**) puis votre `CRON_SECRET`.
3. Enregistrez, puis cliquez sur **Test run**. La réponse doit contenir `"ok":true`.

En complément, Vercel lance aussi ce passage une fois par jour à 7 h (fichier `vercel.json`).

## Étape 6 – Gmail, quand le téléphone sera disponible

Suivez la procédure « mot de passe d'application » vue ensemble, puis ajoutez dans Vercel `GMAIL_UTILISATEUR` et `GMAIL_MOT_DE_PASSE_APPLICATION`. Relancez ensuite le site en faisant une petite modification du README sur GitHub. Tant que Gmail n'est pas configuré, aucun e-mail ne part et rien n'est perdu : les rappels partiront normalement ensuite.

---

## Recette : les tests à faire avant d'annoncer le site

- [ ] Une sortie créée depuis l'espace organisateurs, avec sa photo, apparaît sur le site une fois « Publiée ».
- [ ] Le parcours « Votre inscription, votre engagement ! » s'affiche, et le lien d'accès rapide mène au formulaire.
- [ ] L'inscription est impossible sans la case cochée ; la date d'acceptation apparaît dans la fiche du participant.
- [ ] L'annulation fonctionne jusqu'à H-4, puis le bouton est remplacé par l'invitation à écrire à l'association.
- [ ] Liste d'attente : une annulation inscrit automatiquement la première personne en attente.
- [ ] Le pointage distingue présent, absent prévenu et absent non prévenu.
- [ ] À 4 absences non prévenues, la personne apparaît dans **Liste rouge**, sans être suspendue.
- [ ] Une décision (avertissement, suspension…) exige un motif et apparaît dans la fiche.
- [ ] Le questionnaire arrive environ 3 h après la sortie (Gmail configuré) ; la note moyenne s'affiche sur l'accueil, les commentaires seulement dans l'espace organisateurs.
- [ ] `/organisateurs` est inaccessible sans connexion ; un compte révoqué ne peut plus se connecter.
- [ ] Le site fonctionne sur smartphone, et la page « Installer le site sur mon téléphone » marche sur iPhone et Android.
- [ ] Une sauvegarde est téléchargée (Paramètres, puis **Télécharger une sauvegarde**) et rangée en lieu sûr.

Une fois ces tests réussis, vous pouvez **décommenter la mention de cybersécurité** dans `public/index.html` (cherchez « Mention de cybersécurité »).

## Contenus à fournir par l'ANA (repérés « À COMPLÉTER »)

- Mentions légales : adresse du siège, numéro RNA, directeur ou directrice de la publication.
- Politique de confidentialité : représentant légal, durée de conservation à confirmer, prestataire SMS éventuel.
- CGU : remboursement des sorties payantes, assurance de l'association.
- Accueil : adresses exactes des pages Facebook, Meet5 et Leizup de l'ANA ; logos des partenaires ; textes de « Découvrir Rouen » ; adresse postale et téléphone pour « Contact ».
- Un **logo en haute définition** (au moins 512 × 512 px), pour une icône nette sur les téléphones.

## En cas de problème

- **Une page affiche une erreur** : Vercel, puis votre projet, puis **Logs**. Copiez le message en rouge.
- **Le message parle d'un « index »** dans Firestore : il contient un lien. Cliquez dessus, puis sur **Créer l'index**, et attendez 2 minutes.
- **SMS** : ils sont prêts mais désactivés. Pour les activer, il faut un compte Brevo avec des crédits SMS, les variables `BREVO_API_KEY` et `SMS_EXPEDITEUR`, et la case « SMS activés » dans Paramètres.
