import 'server-only';
import { randomBytes } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { COLLECTIONS } from './modele';

/**
 * Photos des sorties, stockées directement dans Firestore (pas besoin de Firebase Storage,
 * qui exige le forfait payant). La page des organisateurs réduit la photo avant l'envoi
 * (1600 px maximum, JPEG), ce qui la ramène à quelques centaines de Ko.
 */
const TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const TAILLE_MAX = 900 * 1024; // limite d'un document Firestore : 1 Mo

export class ErreurPhoto extends Error {}

export async function enregistrerPhoto(dataUrl: string): Promise<string> {
  const m = /^data:(image\/[a-z]+);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m || !TYPES.includes(m[1])) throw new ErreurPhoto('Format accepté : JPEG, PNG ou WebP.');
  const donnees = Buffer.from(m[2], 'base64');
  if (donnees.length > TAILLE_MAX) throw new ErreurPhoto('Photo trop lourde (900 Ko maximum après réduction).');
  // Vérifie la signature du fichier (pas seulement l'extension annoncée)
  const signatureOk =
    (m[1] === 'image/jpeg' && donnees[0] === 0xff && donnees[1] === 0xd8) ||
    (m[1] === 'image/png' && donnees.subarray(0, 4).toString('hex') === '89504e47') ||
    (m[1] === 'image/webp' && donnees.subarray(8, 12).toString('ascii') === 'WEBP');
  if (!signatureOk) throw new ErreurPhoto("Ce fichier n'est pas une image valide.");
  const id = randomBytes(12).toString('hex');
  await db().collection(COLLECTIONS.photos).doc(id).set({ type: m[1], donnees, creeLe: Timestamp.now() });
  return `/api/photos/${id}`;
}

/** Efface les photos stockées dans Firestore (adresses /api/photos/<id>) ; les autres adresses sont ignorées. */
export async function supprimerPhotos(urls: string[]): Promise<void> {
  const ids = urls.map((u) => /^\/api\/photos\/([a-f0-9]{24})$/.exec(u)?.[1]).filter((x): x is string => !!x);
  for (let i = 0; i < ids.length; i += 400) {
    const lot = db().batch();
    ids.slice(i, i + 400).forEach((id) => lot.delete(db().collection(COLLECTIONS.photos).doc(id)));
    await lot.commit();
  }
}

export async function lirePhoto(id: string): Promise<{ type: string; donnees: Buffer } | null> {
  if (!/^[a-f0-9]{24}$/.test(id)) return null;
  const doc = await db().collection(COLLECTIONS.photos).doc(id).get();
  const d = doc.data();
  if (!d) return null;
  return { type: String(d.type), donnees: Buffer.from(d.donnees as Uint8Array) };
}
