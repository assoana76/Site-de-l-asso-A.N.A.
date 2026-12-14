import 'server-only';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { journaliser } from './journal';
import { COLLECTIONS, type CommentaireIdee, type EtatIdee, type Idee } from './modele';
import { nomsOrganisateurs } from './suivi';

/** Boîte à idées des organisateurs, avec commentaires internes et états. */

const col = () => db().collection(COLLECTIONS.idees);
const iso = (t: Timestamp | null | undefined) => t?.toDate().toISOString() ?? null;

export async function listerIdees() {
  const [snap, auteurs] = await Promise.all([col().orderBy('creeLe', 'desc').limit(500).get(), nomsOrganisateurs()]);
  return Promise.all(
    snap.docs.map(async (d) => {
      const i = d.data() as Idee;
      const coms = await d.ref.collection('commentaires').orderBy('creeLe').get();
      return {
        id: d.id,
        titre: i.titre,
        description: i.description,
        categorie: i.categorie,
        etat: i.etat,
        sortieId: i.sortieId,
        auteur: auteurs.get(i.auteurUid) ?? '?',
        creeLe: iso(i.creeLe),
        commentaires: coms.docs.map((c) => {
          const x = c.data() as CommentaireIdee;
          return { id: c.id, texte: x.texte, auteur: auteurs.get(x.auteurUid) ?? '?', creeLe: iso(x.creeLe) };
        }),
      };
    }),
  );
}

export async function creerIdee(d: { titre: string; description: string; categorie: string; sortieId: string | null }, uid: string) {
  const idee: Idee = { ...d, etat: 'nouvelle', auteurUid: uid, creeLe: Timestamp.now() };
  const ref = await col().add(idee);
  return ref.id;
}

export async function modifierIdee(
  id: string,
  d: Partial<{ titre: string; description: string; categorie: string; sortieId: string | null; etat: EtatIdee }>,
  uid: string,
) {
  await col().doc(id).update(d);
  if (d.etat) await journaliser(uid, 'etat_idee', `idees/${id}`, { etat: d.etat });
}

export async function supprimerIdee(id: string, uid: string) {
  const coms = await col().doc(id).collection('commentaires').get();
  const lot = db().batch();
  coms.docs.forEach((c) => lot.delete(c.ref));
  lot.delete(col().doc(id));
  await lot.commit();
  await journaliser(uid, 'suppression_idee', `idees/${id}`);
}

export async function commenterIdee(id: string, texte: string, uid: string) {
  const c: CommentaireIdee = { texte, auteurUid: uid, creeLe: Timestamp.now() };
  await col().doc(id).collection('commentaires').add(c);
}

/** Modération : suppression d'un message inapproprié. */
export async function supprimerCommentaireIdee(id: string, commentaireId: string, uid: string) {
  await col().doc(id).collection('commentaires').doc(commentaireId).delete();
  await journaliser(uid, 'moderation_commentaire_idee', `idees/${id}/commentaires/${commentaireId}`);
}
