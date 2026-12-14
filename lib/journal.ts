import 'server-only';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { COLLECTIONS } from './modele';

/**
 * Journal des actions sensibles (pointage, commentaires, décisions, exports, comptes…).
 * Consultable par les administrateurs. Un échec d'écriture du journal ne bloque pas l'action.
 */
export async function journaliser(
  auteurUid: string,
  action: string,
  cible: string,
  details: Record<string, unknown> = {},
): Promise<void> {
  try {
    await db().collection(COLLECTIONS.journalAudit).add({
      action,
      auteurUid,
      cible,
      details,
      creeLe: Timestamp.now(),
    });
  } catch (e) {
    console.error('[journal]', e);
  }
}
