import 'server-only';
import { db } from './firebase-admin';
import { COLLECTIONS, PARAMETRES_DEFAUT, type Parametres } from './modele';

/** Lit les paramètres du site ; les valeurs manquantes prennent leur valeur par défaut. */
export async function lireParametres(): Promise<Parametres> {
  const doc = await db().collection(COLLECTIONS.parametres).doc('general').get();
  return { ...PARAMETRES_DEFAUT, ...(doc.exists ? (doc.data() as Partial<Parametres>) : {}) };
}
