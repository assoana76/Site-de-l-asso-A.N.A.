import 'server-only';
import { FieldPath, Timestamp, type DocumentReference } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { COLLECTIONS } from './modele';

/**
 * Sauvegarde et restauration de la base de données (espace organisateurs, administrateurs).
 *
 * Format v2 : les dates sont notées { "$date": "…" } et les fichiers { "$bytes": "<base64>" },
 * ce qui permet de tout remettre en place à l'identique.
 * Les photos sont sauvegardées à part (fichier plus lourd), par petits paquets.
 * La restauration écrase les documents de même identifiant et ne supprime rien d'autre.
 */
export const FORMAT_DONNEES = 'ana-sauvegarde';
export const FORMAT_PHOTOS = 'ana-photos';

/** Collections sauvegardées (les photos à part ; les compteurs anti-robots ne servent à rien) */
export const COLLECTIONS_SAUVEGARDEES = Object.values(COLLECTIONS).filter((c) => c !== 'photos' && c !== 'limites');
const SOUS_COLLECTION_IDEES = 'idees_commentaires';

export class ErreurSauvegarde extends Error {}

/* ---------- Encodage ---------- */

function encoder(v: unknown): unknown {
  if (v instanceof Timestamp) return { $date: v.toDate().toISOString() };
  if (v instanceof Uint8Array) return { $bytes: Buffer.from(v).toString('base64') };
  if (Array.isArray(v)) return v.map(encoder);
  if (v && typeof v === 'object') {
    // Références ou autres objets Firestore inattendus : on garde une trace lisible
    if ('toDate' in v && typeof (v as { toDate: unknown }).toDate === 'function') return { $date: (v as { toDate(): Date }).toDate().toISOString() };
    const r: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) r[k] = encoder(x);
    return r;
  }
  return v;
}

const DATE_V1 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

function decoder(v: unknown, version: number): unknown {
  if (Array.isArray(v)) return v.map((x) => decoder(x, version));
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const cles = Object.keys(o);
    if (cles.length === 1 && typeof o.$date === 'string') {
      const d = new Date(o.$date);
      if (Number.isNaN(d.getTime())) throw new ErreurSauvegarde('Date illisible dans la sauvegarde.');
      return Timestamp.fromDate(d);
    }
    if (cles.length === 1 && typeof o.$bytes === 'string') return Buffer.from(o.$bytes, 'base64');
    const r: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(o)) r[k] = decoder(x, version);
    return r;
  }
  // Anciennes sauvegardes (v1) : les dates étaient écrites en texte
  if (version < 2 && typeof v === 'string' && DATE_V1.test(v)) return Timestamp.fromDate(new Date(v));
  return v;
}

/* ---------- Sauvegarde ---------- */

export async function exporterDonnees() {
  const donnees: Record<string, unknown[]> = {};
  for (const nom of COLLECTIONS_SAUVEGARDEES) {
    const snap = await db().collection(nom).get();
    donnees[nom] = snap.docs.map((d) => ({ _id: d.id, ...(encoder(d.data()) as object) }));
  }
  const idees = await db().collection(COLLECTIONS.idees).get();
  donnees[SOUS_COLLECTION_IDEES] = (
    await Promise.all(
      idees.docs.map(async (i) =>
        (await i.ref.collection('commentaires').get()).docs.map((c) => ({ _idee: i.id, _id: c.id, ...(encoder(c.data()) as object) })),
      ),
    )
  ).flat();
  return { format: FORMAT_DONNEES, version: 2, sauvegardeLe: new Date().toISOString(), donnees };
}

/** Photos par paquets (une réponse doit rester sous 4 Mo). */
export async function exporterPhotos(apres: string | null, max = 3) {
  let q = db().collection(COLLECTIONS.photos).orderBy(FieldPath.documentId()).limit(max);
  if (apres) q = q.startAfter(apres);
  const [snap, total] = await Promise.all([
    q.get(),
    apres ? Promise.resolve(null) : db().collection(COLLECTIONS.photos).count().get().then((c) => c.data().count),
  ]);
  const photos = snap.docs.map((d) => ({ _id: d.id, ...(encoder(d.data()) as object) }));
  return { photos, suivant: snap.size === max ? snap.docs[snap.size - 1].id : null, total };
}

/* ---------- Restauration ---------- */

const ID_VALIDE = /^(?!\.\.?$)[^/]{1,700}$/;

/** Écrit un paquet de documents d'une collection. Renvoie le nombre de documents écrits. */
export async function restaurerLot(collection: string, documents: unknown[], version: number): Promise<number> {
  const autorisees = [...COLLECTIONS_SAUVEGARDEES, SOUS_COLLECTION_IDEES, COLLECTIONS.photos] as string[];
  if (!autorisees.includes(collection)) throw new ErreurSauvegarde(`Collection inconnue : ${collection}`);
  if (!Array.isArray(documents) || documents.length > 500) throw new ErreurSauvegarde('Paquet invalide.');
  const lot = db().batch();
  let n = 0;
  for (const brut of documents) {
    if (!brut || typeof brut !== 'object') continue;
    const { _id, _idee, ...reste } = brut as Record<string, unknown>;
    if (typeof _id !== 'string' || !ID_VALIDE.test(_id)) throw new ErreurSauvegarde('Identifiant de document invalide.');
    let ref: DocumentReference;
    if (collection === SOUS_COLLECTION_IDEES) {
      if (typeof _idee !== 'string' || !ID_VALIDE.test(_idee)) throw new ErreurSauvegarde('Commentaire sans idée.');
      ref = db().collection(COLLECTIONS.idees).doc(_idee).collection('commentaires').doc(_id);
    } else {
      ref = db().collection(collection).doc(_id);
    }
    lot.set(ref, decoder(reste, version) as Record<string, unknown>);
    n++;
  }
  if (n) await lot.commit();
  return n;
}
