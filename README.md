# Site de l'A.N.A. – Accueil des Nouveaux Arrivants

Site de l'association A.N.A., qui organise des sorties pour les habitants de l'agglomération de Rouen.

## Contenu du dossier

```
index.html      la page du site (HTML, CSS et JavaScript dans un seul fichier)
img/logo.png    logo de l'association
img/hero.jpg    photo du bandeau d'accueil
img/noel.jpg    photo de la sortie « Marché de Noël »
img/corderie.jpg photo de la sortie « Corderie Vallois »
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
{id:'corderie', titre:'Visite guidée de la Corderie Vallois', type:'Visite culturelle',
 date:new Date(2026,11,5,14,30), lieu:'Notre-Dame-de-Bondeville', ...,
 img:'img/corderie.jpg', places:15, inscrits:13, attente:0, attenteMax:5}
```

Attention : dans `new Date(année, mois, jour, heure, minute)`, les mois commencent à 0 (janvier = 0, décembre = 11).

Pensez à retirer une sortie du tableau une fois qu'elle est passée.

## Limites de cette version

Cette version est un prototype statique :

- les inscriptions ne sont pas enregistrées (elles disparaissent au rechargement de la page) ;
- aucun e-mail ni SMS n'est envoyé ;
- l'espace administrateur, le sondage et l'espace de discussion ne sont pas encore construits.

GitHub Pages n'héberge que des pages statiques. Pour enregistrer les inscriptions et envoyer les e-mails, il faudra ajouter un service extérieur (base de données et service d'envoi d'e-mails), comme prévu dans le cahier des charges.
