import 'server-only';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { journaliser } from './journal';
import { COLLECTIONS } from './modele';

/**
 * Articles publiés par les organisateurs : rubriques du menu « Découvrir »
 * et rubrique « L'ANA dans la presse » (articles de journaux qui parlent de l'association).
 * articles/{id}
 */
export const RUBRIQUES = {
  agglomeration: "L'agglomération de Rouen",
  bons_plans: 'Les bons plans',
  presse: "L'ANA dans la presse",
} as const;
export type Rubrique = keyof typeof RUBRIQUES;

export type Article = {
  rubrique: Rubrique;
  titre: string;
  resume: string; // quelques lignes, affichées sur la carte
  contenu: string; // texte complet (les retours à la ligne sont conservés)
  photoUrl: string | null;
  lien: string | null; // lien externe : « En savoir plus », ou l'article en ligne pour la presse
  media: string; // presse : nom du journal, de la radio ou du site
  dateParution: string | null; // presse : date de parution (AAAA-MM-JJ)
  publie: boolean;
  auteurUid: string;
  creeLe: Timestamp;
  modifieLe: Timestamp;
};

export type SaisieArticle = Pick<Article, 'rubrique' | 'titre' | 'resume' | 'contenu' | 'photoUrl' | 'lien' | 'media' | 'dateParution' | 'publie'>;

const col = () => db().collection(COLLECTIONS.articles);
const iso = (t: Timestamp | null | undefined) => t?.toDate().toISOString() ?? null;

function versSortie(id: string, a: Article) {
  return {
    id,
    rubrique: a.rubrique,
    rubriqueNom: RUBRIQUES[a.rubrique] ?? '',
    titre: a.titre,
    resume: a.resume,
    contenu: a.contenu,
    photoUrl: a.photoUrl,
    lien: a.lien,
    media: a.media ?? '',
    dateParution: a.dateParution ?? null,
    publie: a.publie,
    creeLe: iso(a.creeLe),
    modifieLe: iso(a.modifieLe),
  };
}

/** Articles publiés d'une rubrique, du plus récent au plus ancien (site public). */
export async function articlesPublies(rubrique: Rubrique) {
  const snap = await col().where('rubrique', '==', rubrique).get();
  return snap.docs
    .map((d) => ({ id: d.id, a: d.data() as Article }))
    .filter((x) => x.a.publie)
    // Presse : par date de parution ; sinon (ou à défaut) par date de création
    .sort((x, y) => (y.a.dateParution ?? '').localeCompare(x.a.dateParution ?? '') || y.a.creeLe.toMillis() - x.a.creeLe.toMillis())
    .map((x) => versSortie(x.id, x.a));
}

/** Un article publié (site public). */
export async function articlePublie(id: string) {
  if (!/^[A-Za-z0-9]{1,40}$/.test(id)) return null;
  const doc = await col().doc(id).get();
  const a = doc.data() as Article | undefined;
  return a && a.publie ? versSortie(doc.id, a) : null;
}

/** Tous les articles, publiés ou non (espace organisateurs). */
export async function tousLesArticles() {
  const snap = await col().get();
  return snap.docs
    .map((d) => versSortie(d.id, d.data() as Article))
    .sort((x, y) => (y.creeLe ?? '').localeCompare(x.creeLe ?? ''));
}

export async function creerArticle(d: SaisieArticle, uid: string): Promise<string> {
  const ts = Timestamp.now();
  const ref = await col().add({ ...d, auteurUid: uid, creeLe: ts, modifieLe: ts });
  await journaliser(uid, 'creation_article', `articles/${ref.id}`, { titre: d.titre });
  return ref.id;
}

export async function modifierArticle(id: string, d: Partial<SaisieArticle>, uid: string) {
  await col().doc(id).update({ ...d, modifieLe: Timestamp.now() });
  await journaliser(uid, 'modification_article', `articles/${id}`, { champs: Object.keys(d) });
}

export async function supprimerArticle(id: string, uid: string) {
  await col().doc(id).delete();
  await journaliser(uid, 'suppression_article', `articles/${id}`);
}
