import 'server-only';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { envoyerEmail, fournisseurEmail, type Email } from './email';
import { COLLECTIONS, type CleModele } from './modele';
import { envoyerSms, smsConfigure } from './sms';

export type ResultatEnvoi = 'envoye' | 'deja_envoye' | 'echec' | 'non_configure';

/**
 * Exécute un envoi UNE SEULE FOIS pour une clé donnée (ex. "rappel_veille:<inscriptionId>").
 * Le document envois/{clé} est créé avant l'envoi : si la même tâche tourne deux fois,
 * la deuxième création échoue et rien n'est renvoyé. Chaque envoi est ainsi tracé.
 */
async function uneFois(
  type: CleModele,
  canal: 'email' | 'sms',
  inscriptionId: string,
  destinataire: string,
  envoyer: () => Promise<void>,
): Promise<ResultatEnvoi> {
  const ref = db().collection(COLLECTIONS.envois).doc(`${type}:${inscriptionId}`);
  try {
    await ref.create({
      type,
      canal,
      inscriptionId,
      destinataire,
      statut: 'en_cours',
      erreur: null,
      creeLe: Timestamp.now(),
    });
  } catch {
    return 'deja_envoye';
  }
  try {
    await envoyer();
    await ref.update({ statut: 'envoye' });
    return 'envoye';
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`[envoi ${type}]`, message);
    await ref.update({ statut: 'echec', erreur: message.slice(0, 500) });
    return 'echec';
  }
}

// Tant que le service d'envoi n'est pas configuré, rien n'est noté : les rappels
// partiront normalement dès que la configuration sera faite.
export async function envoyerEmailUneFois(type: CleModele, inscriptionId: string, email: Email): Promise<ResultatEnvoi> {
  if (!fournisseurEmail()) return 'non_configure';
  return uneFois(type, 'email', inscriptionId, email.a, () => envoyerEmail(email));
}

export async function envoyerSmsUneFois(type: CleModele, inscriptionId: string, telephone: string, texte: string): Promise<ResultatEnvoi> {
  if (!smsConfigure()) return 'non_configure';
  return uneFois(type, 'sms', inscriptionId, telephone, () => envoyerSms(telephone, texte));
}

/** Permet de retenter un envoi en échec (bouton dans l'espace organisateurs). */
export async function oublierEnvoi(cle: string): Promise<void> {
  await db().collection(COLLECTIONS.envois).doc(cle).delete();
}
