# Site de l'A.N.A. – Accueil des Nouveaux Arrivants

Site de l'association A.N.A., qui organise des sorties pour les habitants de l'agglomération de Rouen.

**Technique :** Next.js (TypeScript) déployé sur Vercel, base Firestore (Firebase), e-mails et SMS via Brevo.

## Organisation des fichiers

```
app/api/        les routes du back-end (le serveur)
  sante/        /api/sante : vérifie la connexion à Firestore
lib/
  firebase-admin.ts   connexion à Firebase côté serveur
  modele.ts           MODÈLE DE DONNÉES : toutes les collections et leurs champs
  parametres.ts       lecture des paramètres du site
public/         fichiers servis tels quels (ancienne page index.html, images)
firestore.rules règles de sécurité : tout est fermé, seul le serveur accède à la base
firebase.json   configuration Firebase (règles, émulateurs pour les tests locaux)
.env.example    liste des variables secrètes à saisir dans Vercel (sans les valeurs)
```

## ⚠️ Règle de sécurité n° 1

Le dépôt est **public**. Aucune clé secrète ne doit y figurer : ni fichier `.json` de compte de service,
ni fichier `.env`. Les secrets se saisissent uniquement dans **Vercel > Settings > Environment Variables**.

## Pages du site

- `/` : accueil, sorties et inscription, association, Découvrir Rouen, contact
- `/organisateurs` : espace organisateurs (connexion obligatoire)
- `/evaluation#<lien>` : questionnaire après une sortie
- `/mentions-legales`, `/cgu`, `/confidentialite`, `/installer`

## Avancement

- [x] Fondations, sorties, inscription, annulation H-4 et liste d'attente
- [x] Espace organisateurs (sorties, inscrits, pointage, participants, liste rouge, idées, évaluations, paramètres, comptes, journal, sauvegarde)
- [x] Envois automatiques (`/api/taches`, toutes les 15 min) et évaluations
- [x] RGPD : purge automatique, export, rectification et effacement
- [x] Pages publiques, pages juridiques (à compléter) et installation sur smartphone

Mise en service : voir **MISE-EN-ROUTE.md**.

Domaine : www.asso-ana.fr
