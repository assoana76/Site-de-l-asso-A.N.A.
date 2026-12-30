import 'server-only';
import { randomBytes } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { journaliser } from './journal';
import { COLLECTIONS } from './modele';

/**
 * SORTIES EN PROJET : sorties prévues dont la date n'est pas encore fixée.
 * Rangées dans parametres/projets. Publiées, elles apparaissent sur la page d'accueil
 * (rubrique « Bientôt à l'ANA »), sans inscription possible.
 * « Transformer en sortie » : l'espace organisateurs crée la sortie, puis retire le projet.
 */
export type ProjetSortie = {
  id: string;
  titre: string;
  categorie: string;
  description: string;
  lieu: string;
  periode: string; // « Au printemps », « Courant mars »… (indicatif)
  photoUrl: string;
  publie: boolean;
};
export const MAX_PROJETS = 30;

const ref = () => db().collection(COLLECTIONS.parametres).doc('projets');

function lire(d: Record<string, unknown> | undefined): ProjetSortie[] {
  const t = d?.liste;
  if (!Array.isArray(t)) return [];
  return t
    .filter((x: unknown): x is ProjetSortie => !!x && typeof (x as ProjetSortie).id === 'string' && typeof (x as ProjetSortie).titre === 'string')
    .map((x) => ({
      id: x.id,
      titre: x.titre,
      categorie: typeof x.categorie === 'string' ? x.categorie : '',
      description: typeof x.description === 'string' ? x.description : '',
      lieu: typeof x.lieu === 'string' ? x.lieu : '',
      periode: typeof x.periode === 'string' ? x.periode : '',
      photoUrl: typeof x.photoUrl === 'string' ? x.photoUrl : '',
      publie: x.publie === true,
    }));
}

export async function listerProjets(): Promise<ProjetSortie[]> {
  return lire((await ref().get()).data());
}

export async function projetsPublics() {
  return (await listerProjets())
    .filter((p) => p.publie)
    .map(({ id, titre, categorie, description, lieu, periode, photoUrl }) => ({ id, titre, categorie, description, lieu, periode, photoUrl }));
}

export class ErreurProjet extends Error {}

/** Crée (sans id) ou modifie (avec id) un projet */
export async function enregistrerProjet(p: Omit<ProjetSortie, 'id'> & { id?: string }, uid: string): Promise<ProjetSortie> {
  return db().runTransaction(async (tx) => {
    const liste = lire((await tx.get(ref())).data());
    let projet: ProjetSortie;
    if (p.id) {
      const k = liste.findIndex((x) => x.id === p.id);
      if (k < 0) throw new ErreurProjet('Projet introuvable : il a peut-être déjà été transformé en sortie.');
      projet = { ...p, id: p.id };
      liste[k] = projet;
    } else {
      if (liste.length >= MAX_PROJETS) throw new ErreurProjet(`${MAX_PROJETS} projets au maximum.`);
      projet = { ...p, id: randomBytes(6).toString('hex') };
      liste.push(projet);
    }
    tx.set(ref(), { liste, modifieLe: Timestamp.now(), modifiePar: uid }, { merge: true });
    return projet;
  }).then(async (projet) => {
    await journaliser(uid, p.id ? 'modification_projet' : 'creation_projet', `parametres/projets/${projet.id}`, { titre: projet.titre });
    return projet;
  });
}

/** Retire un projet (supprimé, ou devenu une vraie sortie) */
export async function retirerProjet(id: string, uid: string, raison: 'supprime' | 'transforme') {
  const titre = await db().runTransaction(async (tx) => {
    const liste = lire((await tx.get(ref())).data());
    const p = liste.find((x) => x.id === id);
    if (!p) return null;
    tx.set(ref(), { liste: liste.filter((x) => x.id !== id), modifieLe: Timestamp.now(), modifiePar: uid }, { merge: true });
    return p.titre;
  });
  if (titre !== null) await journaliser(uid, raison === 'transforme' ? 'projet_transforme' : 'suppression_projet', `parametres/projets/${id}`, { titre });
}

/** Change l'ordre d'affichage */
export async function ordonnerProjets(ids: string[], uid: string) {
  await db().runTransaction(async (tx) => {
    const liste = lire((await tx.get(ref())).data());
    const rang = new Map(ids.map((id, k) => [id, k]));
    liste.sort((a, b) => (rang.get(a.id) ?? 999) - (rang.get(b.id) ?? 999));
    tx.set(ref(), { liste, modifieLe: Timestamp.now(), modifiePar: uid }, { merge: true });
  });
}
