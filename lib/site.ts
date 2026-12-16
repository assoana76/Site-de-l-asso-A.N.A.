import 'server-only';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { COLLECTIONS } from './modele';
import { journaliser } from './journal';

/**
 * Réglages visuels du site public, modifiables depuis l'onglet « Photos » de l'espace organisateurs.
 * Stockés dans parametres/site. Si rien n'est enregistré, le site utilise ses photos d'origine.
 */
export type ReglagesSite = {
  photoAccueil: string | null; // grande photo en haut de la page d'accueil
  photoAccueilTexte: string; // description de la photo (pour les personnes malvoyantes)
};

export const SITE_DEFAUT: ReglagesSite = {
  photoAccueil: null,
  photoAccueilTexte: "Un groupe d'amis souriants devant la cathédrale de Rouen",
};

const ref = () => db().collection(COLLECTIONS.parametres).doc('site');

export async function lireReglagesSite(): Promise<ReglagesSite> {
  const d = (await ref().get()).data() ?? {};
  return {
    photoAccueil: typeof d.photoAccueil === 'string' && d.photoAccueil ? d.photoAccueil : null,
    photoAccueilTexte:
      typeof d.photoAccueilTexte === 'string' && d.photoAccueilTexte ? d.photoAccueilTexte : SITE_DEFAUT.photoAccueilTexte,
  };
}

export async function modifierReglagesSite(d: Partial<ReglagesSite>, uid: string) {
  await ref().set({ ...d, modifieLe: Timestamp.now(), modifiePar: uid }, { merge: true });
  await journaliser(uid, 'modification_photos_site', 'parametres/site', d);
}
