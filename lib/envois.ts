import 'server-only';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { envoyerEmail, type Email } from './email';
import { COLLECTIONS, type CleModele } from './modele';

/**
 * Envoie un e-mail UNE SEULE FOIS pour une clé donnée (ex. "confirmation:<inscriptionId>").
 * Le document envois/{clé} est créé avant l'envoi : si la même tâche tourne deux fois,
 * la deuxième création échoue et rien n'est renvoyé. Chaque envoi est ainsi tracé.
 */
export async function envoyerEmailUneFois(
  type: CleModele,
  inscriptionId: string,
  email: Email,
): Promise<'envoye' | 'deja_envoye' | 'echec'> {
  const ref = db().collection(COLLECTIONS.envois).doc(`${type}:${inscriptionId}`);
  try {
    await ref.create({
      type,
      canal: 'email',
      inscriptionId,
      destinataire: email.a,
      statut: 'en_cours',
      erreur: null,
      creeLe: Timestamp.now(),
    });
  } catch {
    return 'deja_envoye';
  }
  try {
    await envoyerEmail(email);
    await ref.update({ statut: 'envoye' });
    return 'envoye';
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`[envoi ${type}]`, message);
    await ref.update({ statut: 'echec', erreur: message.slice(0, 500) });
    return 'echec';
  }
}
