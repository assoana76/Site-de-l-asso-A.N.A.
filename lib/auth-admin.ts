import 'server-only';
import { randomBytes } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { auth, db } from './firebase-admin';
import { envoyerEmail, h, mise_en_page } from './email';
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

/** Alphabet sans caractères ambigus (0/O, 1/l/I) pour un mot de passe lisible dans un e-mail. */
const ALPHABET_PROVISOIRE = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';

function motDePasseProvisoire(longueur = 12): string {
  let resultat = '';
  while (resultat.length < longueur) {
    for (const octet of randomBytes(32)) {
      // 56 caractères : on ignore les octets au-delà de 223 pour éviter tout biais
      if (octet < 224 && resultat.length < longueur) resultat += ALPHABET_PROVISOIRE[octet % ALPHABET_PROVISOIRE.length];
    }
  }
  return resultat;
}

/**
 * Renvoie un mot de passe provisoire à un organisateur (administrateur seulement).
 * - L'e-mail part d'abord : si l'envoi échoue, l'ancien mot de passe reste valable.
 * - L'ancien mot de passe ne fonctionne plus, et les sessions ouvertes sont fermées.
 * - Le mot de passe n'est jamais affiché dans l'espace organisateurs ni inscrit au journal.
 */
export async function envoyerMotDePasseProvisoire(par: OrganisateurConnecte, uid: string): Promise<void> {
  if (uid === par.uid) throw new ErreurAcces(403, 'Pour changer votre propre mot de passe, utilisez « Mot de passe oublié ? ».');
  const doc = await db().collection(COLLECTIONS.organisateurs).doc(uid).get();
  const o = doc.data() as (Organisateur & { supprime?: boolean }) | undefined;
  if (!o || o.supprime) throw new ErreurAcces(403, 'Compte introuvable.');
  if (!o.actif) throw new ErreurAcces(403, 'Ce compte est révoqué. Réactivez-le avant de renvoyer un mot de passe.');
  if (!o.email) throw new ErreurAcces(403, 'Aucune adresse e-mail enregistrée pour ce compte.');

  const provisoire = motDePasseProvisoire();
  const site = process.env.SITE_URL || 'https://www.asso-ana.fr';
  await envoyerEmail({
    a: o.email,
    nom: o.prenom,
    sujet: 'Votre mot de passe provisoire – espace organisateurs A.N.A.',
    html: mise_en_page(
      'Votre mot de passe provisoire',
      `<p>Bonjour ${h(o.prenom)},</p>
<p>Voici votre nouveau mot de passe provisoire pour l'espace organisateurs :</p>
<p style="font-size:20px;font-weight:bold;letter-spacing:1px;font-family:monospace;background:#f5f0fd;padding:12px 16px;border-radius:8px">${h(provisoire)}</p>
<p>Identifiant : <strong>${h(o.email)}</strong></p>
<p><a href="${h(site)}/organisateurs" style="color:#9457E2;font-weight:bold">Ouvrir l'espace organisateurs</a></p>
<p>Une fois connecté(e), choisissez un mot de passe personnel : sur la page de connexion, cliquez sur « Mot de passe oublié ? ». Le lien reçu vous permettra de le remplacer.</p>
<p>Si vous n'êtes pas à l'origine de cette demande, prévenez un administrateur.</p>`,
    ),
    texte: `Bonjour ${o.prenom},\n\nVoici votre nouveau mot de passe provisoire pour l'espace organisateurs : ${provisoire}\nIdentifiant : ${o.email}\nEspace : ${site}/organisateurs\n\nUne fois connecté(e), choisissez un mot de passe personnel avec « Mot de passe oublié ? ».\nSi vous n'êtes pas à l'origine de cette demande, prévenez un administrateur.`,
  });
  await auth().updateUser(uid, { password: provisoire, disabled: false });
  await auth().revokeRefreshTokens(uid);
  await journaliser(par.uid, 'mot_de_passe_provisoire', `organisateurs/${uid}`, { email: o.email });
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
