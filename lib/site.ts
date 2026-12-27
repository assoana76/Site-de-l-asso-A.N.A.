import 'server-only';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { COLLECTIONS } from './modele';
import { journaliser } from './journal';

/**
 * Réglages visuels du site public, modifiables depuis l'onglet « Photos » de l'espace organisateurs.
 * Stockés dans parametres/site. Si rien n'est enregistré, le site utilise sa photo d'origine.
 *
 * Le haut de la page d'accueil est un diaporama : avec une seule photo, elle reste fixe ;
 * avec plusieurs, elles défilent en boucle avec un fondu.
 */
export type ReglagesSite = {
  photosAccueil: string[]; // photos du diaporama, dans l'ordre d'affichage (12 au maximum)
  dureeDiaporama: number; // secondes d'affichage de chaque photo
  photoAccueilTexte: string; // description (lue par les logiciels pour personnes malvoyantes)
  partenaires: Partenaire[]; // plateformes où nous retrouver + partenaires (page d'accueil), dans l'ordre
  faq: QuestionFaq[]; // « Questions fréquentes » de la page d'accueil (seules les questions avec une réponse s'affichent)
  /** @deprecated ancienne photo unique, conservée pour compatibilité */
  photoAccueil: string | null;
};

/** plateforme : site où les participants nous retrouvent ; partenaire : structure avec qui l'ANA a un partenariat */
export type Partenaire = { nom: string; url: string; type: 'plateforme' | 'partenaire' };
export type QuestionFaq = { question: string; reponse: string };
export const MAX_FAQ = 15;
/** Questions proposées au départ : les réponses sont à écrire par l'équipe (une question sans réponse n'apparaît pas) */
export const FAQ_DEFAUT: QuestionFaq[] = [
  { question: 'Faut-il être adhérent, et y a-t-il une cotisation ?', reponse: '' },
  { question: 'Faut-il être nouveau à Rouen pour participer ?', reponse: '' },
  { question: 'Peut-on venir seul, en couple ou avec des enfants ?', reponse: '' },
  { question: 'Les sorties sont-elles payantes ?', reponse: '' },
  { question: 'Que faire si je ne peux plus venir ?', reponse: '' },
  { question: 'Comment reconnaître le groupe au point de rendez-vous ?', reponse: '' },
];
export const MAX_PHOTOS_ACCUEIL = 12;
export const MAX_PARTENAIRES = 20;

/** Liste d'origine, tant que les organisateurs ne l'ont pas modifiée */
export const PARTENAIRES_DEFAUT: Partenaire[] = [
  { nom: 'Facebook', url: 'https://www.facebook.com/groups/590465489338872', type: 'plateforme' },
  { nom: 'Meet5', url: 'https://www.meet5.com/explore/profile/5734246763223648', type: 'plateforme' },
  { nom: 'Leizup', url: 'https://leizup.fr/events/user/11199', type: 'plateforme' },
  { nom: 'Ville de Rouen', url: 'https://rouen.fr/fr/associations/accueil_des_nouveaux_arrivants_ana', type: 'plateforme' },
];

export const SITE_DEFAUT: ReglagesSite = {
  photosAccueil: [],
  dureeDiaporama: 5,
  photoAccueilTexte: "Des membres de l'ANA lors de nos sorties dans l'agglomération de Rouen",
  partenaires: PARTENAIRES_DEFAUT,
  faq: FAQ_DEFAUT,
  photoAccueil: null,
};

const ref = () => db().collection(COLLECTIONS.parametres).doc('site');

export async function lireReglagesSite(): Promise<ReglagesSite> {
  const d = (await ref().get()).data() ?? {};
  let photos: string[] = Array.isArray(d.photosAccueil)
    ? d.photosAccueil.filter((u: unknown): u is string => typeof u === 'string' && !!u).slice(0, MAX_PHOTOS_ACCUEIL)
    : [];
  // Ancien réglage (une seule photo) : repris comme diaporama d'une photo
  if (!Array.isArray(d.photosAccueil) && typeof d.photoAccueil === 'string' && d.photoAccueil) photos = [d.photoAccueil];
  const duree = Number(d.dureeDiaporama);
  return {
    photosAccueil: photos,
    dureeDiaporama: Number.isFinite(duree) && duree >= 2 && duree <= 20 ? duree : SITE_DEFAUT.dureeDiaporama,
    photoAccueilTexte:
      typeof d.photoAccueilTexte === 'string' && d.photoAccueilTexte ? d.photoAccueilTexte : SITE_DEFAUT.photoAccueilTexte,
    partenaires: Array.isArray(d.partenaires)
      ? d.partenaires
          .filter((x: unknown): x is Partenaire => !!x && typeof (x as Partenaire).nom === 'string' && typeof (x as Partenaire).url === 'string')
          // Listes enregistrées avant la distinction : considérées comme des plateformes
          .map((x: Partenaire): Partenaire => ({ nom: x.nom, url: x.url, type: x.type === 'partenaire' ? 'partenaire' : 'plateforme' }))
          .slice(0, MAX_PARTENAIRES)
      : PARTENAIRES_DEFAUT,
    faq: Array.isArray(d.faq)
      ? d.faq
          .filter((x: unknown): x is QuestionFaq => !!x && typeof (x as QuestionFaq).question === 'string')
          .map((x: QuestionFaq): QuestionFaq => ({ question: x.question, reponse: typeof x.reponse === 'string' ? x.reponse : '' }))
          .slice(0, MAX_FAQ)
      : FAQ_DEFAUT,
    photoAccueil: photos[0] ?? null,
  };
}

export async function modifierReglagesSite(
  d: Partial<Pick<ReglagesSite, 'photosAccueil' | 'dureeDiaporama' | 'photoAccueilTexte' | 'partenaires' | 'faq'>>,
  uid: string,
) {
  const maj: Record<string, unknown> = { ...d, modifieLe: Timestamp.now(), modifiePar: uid };
  if (d.photosAccueil) maj.photoAccueil = d.photosAccueil[0] ?? null;
  await ref().set(maj, { merge: true });
  await journaliser(uid, 'modification_photos_site', 'parametres/site', d);
}
