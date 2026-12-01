# Site de l'A.N.A. – Accueil des Nouveaux Arrivants

Site de l'association A.N.A., qui organise des sorties pour les habitants de l'agglomération de Rouen.

## Contenu du dossier

```
index.html      la page du site (HTML, CSS et JavaScript dans un seul fichier)
img/logo.png    logo de l'association
img/hero.jpg    photo du bandeau d'accueil
img/noel.jpg    photo de la sortie « Marché de Noël »
img/corderie.jpg photo de la sortie « Corderie Vallois »
firestore.rules règles de sécurité de la base Firebase (à copier dans la console)
.nojekyll       indique à GitHub Pages de servir les fichiers tels quels
```

## Mettre le site en ligne avec GitHub Pages

1. Créez un dépôt sur GitHub (par exemple `site-ana`).
2. Envoyez tous les fichiers de ce dossier à la racine du dépôt, en gardant le dossier `img`.
   Sur le site de GitHub : bouton **Add file → Upload files**, puis glissez-déposez les fichiers et le dossier `img`.
3. Allez dans **Settings → Pages**.
4. Dans **Source**, choisissez **Deploy from a branch**, puis la branche `main` et le dossier `/ (root)`. Cliquez sur **Save**.
5. Après une ou deux minutes, le site est disponible à l'adresse `https://<votre-nom-github>.github.io/site-ana/`.

## Modifier les sorties

Les sorties sont décrites au début du script, dans `index.html`, dans le tableau `sorties` :

```js
{id:'corderie-2026-12-05', titre:'Visite guidée de la Corderie Vallois', type:'Visite culturelle',
 date:new Date(2026,11,5,14,30), lieu:'Notre-Dame-de-Bondeville', ...,
 img:'img/corderie.jpg', places:15, attenteMax:5}
```

- `id` doit être unique et ne jamais changer une fois les inscriptions ouvertes (il relie la sortie à ses inscrits dans Firebase). Utilisez des lettres, des chiffres et des tirets, avec la date à la fin.
- Dans `new Date(année, mois, jour, heure, minute)`, les mois commencent à 0 (janvier = 0, décembre = 11).
- Les sorties passées disparaissent automatiquement de la page.

## Base de données Firebase

Les inscriptions sont enregistrées dans Firestore, la base de données du projet Firebase `accueil-des-nouveaux-arrivants`. À faire une seule fois :

1. Dans la [console Firebase](https://console.firebase.google.com/), ouvrez le projet, puis **Firestore Database > Créer une base de données**.
2. Choisissez **mode production** et une région en Europe (par exemple `europe-west9`, Paris). La région ne peut plus être changée ensuite.
3. Ouvrez l'onglet **Règles**, remplacez tout le contenu par celui du fichier `firestore.rules`, puis cliquez sur **Publier**.

C'est tout : le site crée lui-même les données à la première inscription.

**Où voir les inscrits ?** Dans la console Firebase, **Firestore Database > Données** :

- `compteurs` : un document par sortie, avec le nombre d'inscrits et de personnes en liste d'attente ;
- `inscriptions` : un document par inscription (prénom, nom, e-mail, téléphone, statut `inscrit`, `attente` ou `annule`, date).

Grâce aux règles de sécurité, ces coordonnées ne sont visibles que dans la console, jamais sur le site. Chaque inscrit reçoit un lien personnel secret pour retrouver ou annuler son inscription.

**La clé `apiKey` visible dans `index.html` n'est pas un mot de passe** : Firebase la conçoit pour être publique. La protection des données vient des règles de sécurité.

**Mode démonstration :** si Firebase ne répond pas (base pas encore créée, pas de connexion), le site fonctionne quand même, mais n'enregistre rien. Un message l'indique sous les sorties.

## Limites de cette version

- **Aucun e-mail ni SMS n'est envoyé.** Les e-mails automatiques (confirmation, rappel à J-2, place libérée) demandent des Cloud Functions Firebase ou l'extension « Trigger Email », qui nécessitent le forfait Blaze (paiement à l'usage, généralement gratuit pour ce volume).
- **Liste d'attente :** quand un inscrit annule, le compteur libère la place pour la liste d'attente, mais la personne suivante n'est pas prévenue automatiquement. L'administrateur la repère dans la console (statut `attente`, plus petit `rang`) et la contacte.
- **Pas encore construits :** l'espace administrateur, le sondage après la sortie et l'espace de discussion.
