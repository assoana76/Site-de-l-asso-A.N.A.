import 'server-only';
import { cert, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

/**
 * Connexion à Firebase côté serveur.
 * Ce fichier ne peut pas être importé dans du code exécuté par le navigateur
 * (grâce à `server-only`) : la clé privée ne quitte jamais le serveur.
 */
function app(): App {
  const existante = getApps()[0];
  if (existante) return existante;

  const projectId = process.env.FIREBASE_PROJECT_ID;
  if (!projectId) throw new Error('Variable FIREBASE_PROJECT_ID manquante');

  // Tests en local : les émulateurs Firebase n'ont pas besoin de clé
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    return initializeApp({ projectId });
  }

  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  // Vercel peut stocker les retours à la ligne sous la forme "\n" : on les rétablit
  const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n');
  if (!clientEmail || !privateKey) {
    throw new Error('Variables FIREBASE_CLIENT_EMAIL ou FIREBASE_PRIVATE_KEY manquantes');
  }

  return initializeApp({ credential: cert({ projectId, clientEmail, privateKey }) });
}

let _db: Firestore | null = null;

/** Base de données Firestore */
export function db(): Firestore {
  if (!_db) {
    _db = getFirestore(app());
    try {
      // preferRest : connexion HTTP légère au lieu de gRPC. Beaucoup plus rapide au
      // « réveil » d'une fonction Vercel (démarrage à froid), ce qui évite des pages lentes.
      _db.settings({ ignoreUndefinedProperties: true, preferRest: true });
    } catch {
      // déjà configurée (rechargement à chaud en développement)
    }
  }
  return _db;
}

/** Authentification des organisateurs */
export function auth(): Auth {
  return getAuth(app());
}
