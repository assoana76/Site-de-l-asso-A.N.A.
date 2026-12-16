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
  /** @deprecated ancienne photo unique, conservée pour compatibilité */
  photoAccueil: string | null;
};

export const MAX_PHOTOS_ACCUEIL = 12;

export const SITE_DEFAUT: ReglagesSite = {
  photosAccueil: [],
  dureeDiaporama: 5,
  photoAccueilTexte: "Des membres de l'ANA lors de nos sorties dans l'agglomération de Rouen",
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
    photoAccueil: photos[0] ?? null,
  };
}

export async function modifierReglagesSite(
  d: Partial<Pick<ReglagesSite, 'photosAccueil' | 'dureeDiaporama' | 'photoAccueilTexte'>>,
  uid: string,
) {
  const maj: Record<string, unknown> = { ...d, modifieLe: Timestamp.now(), modifiePar: uid };
  if (d.photosAccueil) maj.photoAccueil = d.photosAccueil[0] ?? null;
  await ref().set(maj, { merge: true });
  await journaliser(uid, 'modification_photos_site', 'parametres/site', d);
}
