import 'server-only';
import { randomBytes } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { auth, db } from './firebase-admin';
import { journaliser } from './journal';
import { COLLECTIONS, type Organisateur, type Role } from './modele';

/**
 * Connexion des organisateurs.
 * - Mot de passe vérifié par Firebase Authentication (jamais stocké par le site).
 * - Le serveur crée ensuite un "cookie de session" Firebase : httpOnly (invisible pour
 *   les scripts de la page), secure (HTTPS uniquement), SameSite=Strict, valable 12 h.
 * - À chaque requête, le cookie est vérifié ET le compte doit être actif dans
 *   organisateurs/{uid} : désactiver un compte coupe l'accès immédiatement.
 */

export const COOKIE_SESSION = '__session';
export const DUREE_SESSION_MS = 12 * 3600 * 1000;

export type OrganisateurConnecte = Organisateur & { uid: string };

export class ErreurAcces extends Error {
  constructor(public status: 401 | 403, message: string) {
    super(message);
  }
}

function cleWeb(): string {
  const k = process.env.FIREBASE_WEB_API_KEY;
  if (!k) throw new Error('Variable FIREBASE_WEB_API_KEY manquante');
  return k;
}

async function appelIdentity(chemin: string, corps: Record<string, unknown>) {
  const rep = await fetch(`https://identitytoolkit.googleapis.com/v1/${chemin}?key=${cleWeb()}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(corps),
    signal: AbortSignal.timeout(10_000),
  });
  const json = (await rep.json().catch(() => ({}))) as Record<string, any>;
  return { ok: rep.ok, json };
}

/** Vérifie e-mail + mot de passe et renvoie le cookie de session à poser. */
export async function connecter(email: string, motDePasse: string): Promise<{ cookie: string; org: OrganisateurConnecte }> {
  const { ok, json } = await appelIdentity('accounts:signInWithPassword', {
    email,
    password: motDePasse,
    returnSecureToken: true,
  });
  if (!ok) {
    const code = String(json?.error?.message ?? '');
    if (code.startsWith('TOO_MANY_ATTEMPTS')) {
      throw new ErreurAcces(401, 'Trop de tentatives. Réessayez dans quelques minutes.');
    }
    if (code === 'USER_DISABLED') throw new ErreurAcces(403, 'Ce compte est désactivé.');
    throw new ErreurAcces(401, 'E-mail ou mot de passe incorrect.');
  }
  const uid = String(json.localId);
  const org = await organisateurActif(uid, String(json.email ?? email));
  const cookie = await auth().createSessionCookie(String(json.idToken), { expiresIn: DUREE_SESSION_MS });
  await journaliser(uid, 'connexion', `organisateurs/${uid}`);
  return { cookie, org };
}

/**
 * Lit la fiche organisateur. Premier démarrage : si aucun administrateur n'existe encore
 * et que l'e-mail correspond à ADMIN_INITIAL_EMAIL, la fiche administrateur est créée.
 */
async function organisateurActif(uid: string, email: string): Promise<OrganisateurConnecte> {
  const ref = db().collection(COLLECTIONS.organisateurs).doc(uid);
  const doc = await ref.get();
  if (doc.exists) {
    const o = doc.data() as Organisateur;
    if (!o.actif) throw new ErreurAcces(403, 'Votre accès a été révoqué. Contactez un administrateur.');
    return { ...o, uid };
  }
  const initial = process.env.ADMIN_INITIAL_EMAIL?.trim().toLowerCase();
  if (initial && initial === email.toLowerCase()) {
    const admins = await db().collection(COLLECTIONS.organisateurs).where('role', '==', 'admin').limit(1).get();
    if (admins.empty) {
      const o: Organisateur = {
        prenom: email.split('@')[0],
        fonction: 'Administrateur',
        email: email.toLowerCase(),
        role: 'admin',
        actif: true,
        creeLe: Timestamp.now(),
      };
      await ref.set(o);
      await journaliser(uid, 'creation_premier_admin', `organisateurs/${uid}`);
      return { ...o, uid };
    }
  }
  throw new ErreurAcces(403, "Ce compte n'a pas accès à l'espace organisateurs.");
}

/** Vérifie la session d'une requête. `adminSeulement` réserve l'action aux administrateurs. */
export async function exigerOrganisateur(req: Request, adminSeulement = false): Promise<OrganisateurConnecte> {
  const cookie = lireCookie(req, COOKIE_SESSION);
  if (!cookie) throw new ErreurAcces(401, 'Veuillez vous connecter.');
  let uid: string;
  try {
    uid = (await auth().verifySessionCookie(cookie, true)).uid;
  } catch {
    throw new ErreurAcces(401, 'Session expirée. Veuillez vous reconnecter.');
  }
  const doc = await db().collection(COLLECTIONS.organisateurs).doc(uid).get();
  const o = doc.data() as Organisateur | undefined;
  if (!o || !o.actif) throw new ErreurAcces(403, 'Accès refusé.');
  if (adminSeulement && o.role !== 'admin') throw new ErreurAcces(403, 'Action réservée aux administrateurs.');
  return { ...o, uid };
}

/** Protection contre les requêtes envoyées depuis un autre site (CSRF). */
export function verifierOrigine(req: Request): void {
  if (req.method === 'GET' || req.method === 'HEAD') return;
  if (req.headers.get('x-ana') !== '1') throw new ErreurAcces(403, 'Requête refusée.');
  const origine = req.headers.get('origin');
  if (origine) {
    const hote = req.headers.get('x-forwarded-host') || req.headers.get('host');
    if (new URL(origine).host !== hote) throw new ErreurAcces(403, 'Requête refusée.');
  }
}

export function lireCookie(req: Request, nom: string): string | null {
  const brut = req.headers.get('cookie') || '';
  for (const morceau of brut.split(';')) {
    const [k, ...v] = morceau.trim().split('=');
    if (k === nom) return decodeURIComponent(v.join('='));
  }
  return null;
}

/** Envoie l'e-mail Firebase "réinitialiser le mot de passe" (gratuit, envoyé par Firebase). */
export async function envoyerLienMotDePasse(email: string): Promise<void> {
  await appelIdentity('accounts:sendOobCode', { requestType: 'PASSWORD_RESET', email });
}

/**
 * Suppression définitive d'un compte organisateur.
 * - Le compte de connexion Firebase est supprimé : la personne ne peut plus se connecter.
 * - La fiche est conservée sous forme réduite (prénom seulement, e-mail effacé) pour que
 *   l'historique reste lisible (« commentaire de Laura », journal des actions).
 */
export async function supprimerOrganisateur(par: OrganisateurConnecte, uid: string): Promise<void> {
  if (uid === par.uid) throw new ErreurAcces(403, 'Vous ne pouvez pas supprimer votre propre compte.');
  const ref = db().collection(COLLECTIONS.organisateurs).doc(uid);
  const doc = await ref.get();
  const o = doc.data() as Organisateur | undefined;
  if (!o) throw new ErreurAcces(403, 'Compte introuvable.');
  if (o.role === 'admin') {
    const admins = await db().collection(COLLECTIONS.organisateurs).where('role', '==', 'admin').get();
    const autres = admins.docs.filter((d) => d.id !== uid && (d.data() as Organisateur).actif);
    if (!autres.length) throw new ErreurAcces(403, 'Impossible de supprimer le dernier administrateur actif.');
  }
  try {
    await auth().deleteUser(uid);
  } catch (e) {
    // compte de connexion déjà absent : on continue
    console.error('[suppression compte]', e);
  }
  await ref.set({ prenom: o.prenom, fonction: o.fonction, email: '', role: 'organisateur', actif: false, supprime: true, supprimeLe: Timestamp.now(), creeLe: o.creeLe });
  await journaliser(par.uid, 'suppression_compte', `organisateurs/${uid}`, { prenom: o.prenom });
}

/** Création d'un compte organisateur par un administrateur. */
export async function creerOrganisateur(
  par: OrganisateurConnecte,
  d: { prenom: string; fonction: string; email: string; role: Role },
): Promise<string> {
  const email = d.email.toLowerCase();
  let uid: string;
  try {
    uid = (await auth().getUserByEmail(email)).uid;
  } catch {
    uid = (
      await auth().createUser({ email, password: randomBytes(24).toString('base64url'), displayName: d.prenom })
    ).uid;
  }
  const o: Organisateur = { prenom: d.prenom, fonction: d.fonction, email, role: d.role, actif: true, creeLe: Timestamp.now() };
  await db().collection(COLLECTIONS.organisateurs).doc(uid).set(o);
  await auth().updateUser(uid, { disabled: false });
  await envoyerLienMotDePasse(email);
  await journaliser(par.uid, 'creation_compte', `organisateurs/${uid}`, { email, role: d.role });
  return uid;
}

export async function modifierOrganisateur(
  par: OrganisateurConnecte,
  uid: string,
  d: Partial<Pick<Organisateur, 'prenom' | 'fonction' | 'role' | 'actif'>>,
): Promise<void> {
  if (uid === par.uid && (d.actif === false || (d.role !== undefined && d.role !== 'admin'))) {
    throw new ErreurAcces(403, 'Vous ne pouvez pas retirer vos propres droits.');
  }
  await db().collection(COLLECTIONS.organisateurs).doc(uid).update(d);
  if (d.actif === false) {
    await auth().updateUser(uid, { disabled: true });
    await auth().revokeRefreshTokens(uid); // les sessions ouvertes sont invalidées
  } else if (d.actif === true) {
    await auth().updateUser(uid, { disabled: false });
  }
  await journaliser(par.uid, 'modification_compte', `organisateurs/${uid}`, d);
}
