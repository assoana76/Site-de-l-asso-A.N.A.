import 'server-only';
import { createHash, createHmac } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { COLLECTIONS } from './modele';

/**
 * Jeton du lien personnel d'une inscription : 32 caractères impossibles à deviner,
 * calculés à partir de l'identifiant de l'inscription et d'une clé secrète (JETON_SECRET).
 * On peut ainsi remettre le même lien dans chaque e-mail (rappels, promotion…)
 * sans jamais stocker le jeton en clair dans la base.
 * ⚠️ Changer JETON_SECRET rend tous les liens déjà envoyés inutilisables.
 */
export function jetonPour(inscriptionId: string): string {
  const secret = process.env.JETON_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('Variable JETON_SECRET manquante ou trop courte (32 caractères minimum)');
  }
  return createHmac('sha256', secret).update(`inscription:${inscriptionId}`).digest('base64url').slice(0, 32);
}

/** Jeton du lien unique vers le questionnaire d'évaluation (différent du lien personnel). */
export function jetonEvaluationPour(inscriptionId: string): string {
  const secret = process.env.JETON_SECRET;
  if (!secret || secret.length < 32) throw new Error('Variable JETON_SECRET manquante ou trop courte');
  return createHmac('sha256', secret).update(`evaluation:${inscriptionId}`).digest('base64url').slice(0, 32);
}

/** Empreinte SHA-256 : on ne stocke jamais un jeton ou une adresse IP en clair. */
export function empreinte(valeur: string): string {
  return createHash('sha256').update(valeur).digest('hex');
}

export function jetonValide(jeton: string): boolean {
  return /^[A-Za-z0-9_-]{20,64}$/.test(jeton);
}

/** Adresse IP du visiteur, transmise par Vercel. */
export function ipClient(req: Request): string {
  const h = req.headers;
  return h.get('x-real-ip') || h.get('x-forwarded-for')?.split(',')[0]?.trim() || 'inconnue';
}

/**
 * Limite le nombre d'actions par adresse IP (protection contre les robots).
 * Renvoie false si la limite est atteinte.
 */
export async function verifierLimite(
  action: string,
  ip: string,
  max: number,
  fenetreMinutes: number,
): Promise<boolean> {
  const tranche = Math.floor(Date.now() / (fenetreMinutes * 60_000));
  const ref = db()
    .collection(COLLECTIONS.limites)
    .doc(`${action}_${empreinte(ip).slice(0, 32)}_${tranche}`);
  return db().runTransaction(async (tx) => {
    const doc = await tx.get(ref);
    const n = (doc.exists ? (doc.data()?.n as number) : 0) || 0;
    if (n >= max) return false;
    tx.set(ref, {
      n: n + 1,
      // date après laquelle ce compteur peut être supprimé (purge, étape 8)
      expireLe: Timestamp.fromMillis((tranche + 1) * fenetreMinutes * 60_000),
    });
    return true;
  });
}
