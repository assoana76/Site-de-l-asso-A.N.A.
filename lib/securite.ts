import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { COLLECTIONS } from './modele';

/** Jeton secret du lien personnel : 32 caractères aléatoires, impossible à deviner. */
export function genererJeton(): string {
  return randomBytes(24).toString('base64url');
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
