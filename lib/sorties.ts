import 'server-only';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { COLLECTIONS, type Sortie } from './modele';

export const FUSEAU = 'Europe/Paris';
export const MAX_ALBUM = 60; // photos au maximum dans l'album d'une sortie

/** Ce que le public a le droit de voir d'une sortie (aucune donnée personnelle). */
export type SortiePublique = {
  id: string;
  titre: string;
  categorie: string;
  description: string;
  lieu: string;
  debut: string; // date ISO (UTC)
  dateTexte: string; // ex. "samedi 19 décembre 2026"
  heureTexte: string; // ex. "17h00"
  photoUrl: string | null;
  album: string[];
  prix: string | null;
  places: number;
  placesRestantes: number;
  attenteRestante: number;
  etat: 'ouverte' | 'liste_attente' | 'complete';
};

/** Les identifiants de sortie ne contiennent que lettres, chiffres, tirets et soulignés. */
export function idSortieValide(id: string): boolean {
  return /^[A-Za-z0-9_-]{1,100}$/.test(id);
}

/** Date et heure à l'heure de Paris, quel que soit le fuseau du serveur. */
export function formaterDate(d: Date): { jour: string; heure: string } {
  const jour = new Intl.DateTimeFormat('fr-FR', {
    timeZone: FUSEAU,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(d);
  const heure = new Intl.DateTimeFormat('fr-FR', {
    timeZone: FUSEAU,
    hour: '2-digit',
    minute: '2-digit',
  })
    .format(d)
    .replace(':', 'h');
  return { jour, heure };
}

const nombre = (v: unknown, defaut: number) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : defaut;
const texte = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/**
 * Lit une sortie telle qu'elle est stockée et complète les champs absents.
 * Permet de créer une sortie à la main dans la console Firebase en attendant
 * le tableau de bord (étape 6). Renvoie null si un champ indispensable manque.
 */
export function normaliserSortie(data: Record<string, unknown> | undefined): Sortie | null {
  if (!data) return null;
  const titre = texte(data.titre);
  if (!titre || !(data.debut instanceof Timestamp)) return null;
  const places = nombre(data.places, 0);
  if (places < 1) return null;
  const maintenant = Timestamp.now();
  return {
    titre,
    categorie: texte(data.categorie),
    description: texte(data.description),
    lieu: texte(data.lieu),
    debut: data.debut,
    photoUrl: texte(data.photoUrl) || null,
    album: Array.isArray(data.album) ? data.album.filter((u): u is string => typeof u === 'string' && !!u).slice(0, MAX_ALBUM) : [],
    consignes: texte(data.consignes),
    prix: texte(data.prix) || null,
    places,
    attenteMax: nombre(data.attenteMax, 0),
    publiee: data.publiee === true,
    nbConfirmes: nombre(data.nbConfirmes, 0),
    nbAttente: nombre(data.nbAttente, 0),
    dernierRangAttente: nombre(data.dernierRangAttente, 0),
    questionsFacultatives: Array.isArray(data.questionsFacultatives)
      ? data.questionsFacultatives.filter((q): q is string => typeof q === 'string')
      : [],
    creeLe: data.creeLe instanceof Timestamp ? data.creeLe : maintenant,
    modifieLe: data.modifieLe instanceof Timestamp ? data.modifieLe : maintenant,
  };
}

/** Transforme une sortie en version publique, avec les places restantes calculées. */
export function versPublic(id: string, s: Sortie): SortiePublique {
  const d = s.debut.toDate();
  const { jour, heure } = formaterDate(d);
  const placesRestantes = Math.max(0, s.places - s.nbConfirmes);
  const attenteRestante = Math.max(0, s.attenteMax - s.nbAttente);
  const etat = placesRestantes > 0 ? 'ouverte' : attenteRestante > 0 ? 'liste_attente' : 'complete';
  return {
    id,
    titre: s.titre,
    categorie: s.categorie,
    description: s.description,
    lieu: s.lieu,
    debut: d.toISOString(),
    dateTexte: jour,
    heureTexte: heure,
    photoUrl: s.photoUrl,
    album: s.album,
    // « 0 » ou « 0 € » s'affiche « Gratuit »
    prix: s.prix && /^0+([.,]0+)?\s*(€|euros?)?$/i.test(s.prix) ? 'Gratuit' : s.prix,
    places: s.places,
    placesRestantes,
    attenteRestante,
    etat,
  };
}

/** Sorties publiées dont le début n'est pas encore passé, de la plus proche à la plus lointaine. */
export async function listerSortiesAVenir(): Promise<SortiePublique[]> {
  // Le filtre "publiee" est fait ici plutôt que dans la requête : cela évite
  // de devoir créer un index composé dans Firestore.
  const snap = await db()
    .collection(COLLECTIONS.sorties)
    .where('debut', '>=', Timestamp.now())
    .orderBy('debut')
    .limit(100)
    .get();

  const resultat: SortiePublique[] = [];
  for (const doc of snap.docs) {
    const s = normaliserSortie(doc.data());
    if (s && s.publiee) resultat.push(versPublic(doc.id, s));
  }
  return resultat;
}

/** Une sortie publiée, ou null si elle n'existe pas ou n'est pas publiée. */
export async function lireSortiePublique(id: string): Promise<SortiePublique | null> {
  if (!idSortieValide(id)) return null;
  const doc = await db().collection(COLLECTIONS.sorties).doc(id).get();
  const s = normaliserSortie(doc.data());
  if (!s || !s.publiee) return null;
  return versPublic(doc.id, s);
}

/** Sorties publiées déjà passées, de la plus récente à la plus ancienne. */
export async function listerSortiesPassees(limite = 200): Promise<SortiePublique[]> {
  const snap = await db()
    .collection(COLLECTIONS.sorties)
    .where('debut', '<', Timestamp.now())
    .orderBy('debut', 'desc')
    .limit(limite)
    .get();
  const resultat: SortiePublique[] = [];
  for (const doc of snap.docs) {
    const s = normaliserSortie(doc.data());
    if (s && s.publiee) resultat.push(versPublic(doc.id, s));
  }
  return resultat;
}
