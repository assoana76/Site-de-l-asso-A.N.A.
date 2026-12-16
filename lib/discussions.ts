import 'server-only';
import { Timestamp, type DocumentReference } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { COLLECTIONS, type Inscription, type Participant } from './modele';
import { normaliserSortie } from './sorties';
import { empreinte, jetonPour } from './securite';
import { envoyerEmail, h, mise_en_page } from './email';
import { journaliser } from './journal';
import type { OrganisateurConnecte } from './auth-admin';

/**
 * Discussion de chaque sortie.
 * - Réservée aux personnes inscrites (place confirmée ou liste d'attente) et aux organisateurs.
 * - Les participants y accèdent sans compte, grâce à leur lien personnel (jeton).
 * - Seuls le prénom et l'initiale du nom sont affichés aux autres participants.
 * - Ouverte jusqu'à 7 jours après la sortie, puis en lecture seule.
 * - Effacée automatiquement 3 mois après la sortie (purge quotidienne).
 */
export const LONGUEUR_MAX = 1000;
const JOUR = 86_400_000;
const OUVERTE_APRES_JOURS = 7;
export const CONSERVATION_JOURS = 90;

export type MessageDiscussion = {
  sortieId: string;
  sortieDebut: Timestamp; // pour la purge
  auteurType: 'participant' | 'organisateur';
  participantId: string | null;
  inscriptionId: string | null;
  uid: string | null; // organisateur
  nomAffiche: string;
  texte: string;
  supprime: boolean;
  luParOrga: boolean;
  creeLe: Timestamp;
};

export class ErreurDiscussion extends Error {
  constructor(
    message: string,
    public status: 400 | 403 | 404 | 409 = 400,
  ) {
    super(message);
  }
}

const col = () => db().collection(COLLECTIONS.discussions);

const nomCourt = (p?: Participant) =>
  p ? `${(p.prenom || '').trim()} ${(p.nom || '').trim().charAt(0).toUpperCase()}${p.nom ? '.' : ''}`.trim() || 'Participant' : 'Participant';

function nettoyer(texte: string): string {
  const t = String(texte ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!t) throw new ErreurDiscussion('Le message est vide.');
  if (t.length > LONGUEUR_MAX) throw new ErreurDiscussion(`Message trop long (${LONGUEUR_MAX} caractères maximum).`);
  return t;
}

const estOuverte = (debut: Timestamp) => Date.now() < debut.toMillis() + OUVERTE_APRES_JOURS * JOUR;

/** Inscription correspondant au lien personnel, si elle donne accès à la discussion. */
async function contexte(jeton: string) {
  const snap = await db().collection(COLLECTIONS.inscriptions).where('jetonHash', '==', empreinte(jeton)).limit(1).get();
  const doc = snap.docs[0];
  if (!doc) throw new ErreurDiscussion('Lien invalide.', 404);
  const ins = doc.data() as Inscription;
  if (ins.statut === 'annulee') throw new ErreurDiscussion('Votre inscription est annulée : la discussion ne vous est plus accessible.', 403);
  const [s, p] = await Promise.all([
    db().collection(COLLECTIONS.sorties).doc(ins.sortieId).get(),
    db().collection(COLLECTIONS.participants).doc(ins.participantId).get(),
  ]);
  const sortie = normaliserSortie(s.data());
  if (!sortie) throw new ErreurDiscussion('Sortie introuvable.', 404);
  return { inscriptionId: doc.id, ins, sortieId: ins.sortieId, sortie, participant: p.data() as Participant | undefined };
}

async function messagesDe(sortieId: string) {
  // Pas de tri dans la requête : cela évite un index composé dans Firestore
  const snap = await col().where('sortieId', '==', sortieId).limit(500).get();
  return snap.docs
    .map((d) => ({ id: d.id, ref: d.ref, ...(d.data() as MessageDiscussion) }))
    .sort((a, b) => a.creeLe.toMillis() - b.creeLe.toMillis());
}

const versSortie = (m: Awaited<ReturnType<typeof messagesDe>>[number]) => ({
  id: m.id,
  auteur: m.nomAffiche,
  organisateur: m.auteurType === 'organisateur',
  texte: m.supprime ? '' : m.texte,
  supprime: m.supprime,
  date: m.creeLe.toDate().toISOString(),
});

/* ---------------- Côté participant (lien personnel) ---------------- */

export async function lireDiscussion(jeton: string) {
  const c = await contexte(jeton);
  const msgs = await messagesDe(c.sortieId);
  return {
    sortie: { id: c.sortieId, titre: c.sortie.titre },
    moi: nomCourt(c.participant),
    ouverte: estOuverte(c.sortie.debut),
    messages: msgs.map((m) => ({ ...versSortie(m), moi: m.inscriptionId === c.inscriptionId })),
  };
}

export async function publierParticipant(jeton: string, texte: string) {
  const c = await contexte(jeton);
  if (!estOuverte(c.sortie.debut)) throw new ErreurDiscussion('La discussion de cette sortie est close.', 409);
  const t = nettoyer(texte);
  await col().add({
    sortieId: c.sortieId,
    sortieDebut: c.sortie.debut,
    auteurType: 'participant',
    participantId: c.ins.participantId,
    inscriptionId: c.inscriptionId,
    uid: null,
    nomAffiche: nomCourt(c.participant),
    texte: t,
    supprime: false,
    luParOrga: false,
    creeLe: Timestamp.now(),
  } satisfies MessageDiscussion);
}

/** Un participant peut retirer ses propres messages. */
export async function supprimerParAuteur(jeton: string, messageId: string) {
  const c = await contexte(jeton);
  const ref = col().doc(messageId);
  const m = (await ref.get()).data() as MessageDiscussion | undefined;
  if (!m || m.inscriptionId !== c.inscriptionId) throw new ErreurDiscussion('Message introuvable.', 404);
  await ref.update({ supprime: true, texte: '' });
}

/* ---------------- Côté organisateurs ---------------- */

export async function lireDiscussionAdmin(sortieId: string) {
  const msgs = await messagesDe(sortieId);
  const nonLus = msgs.filter((m) => !m.luParOrga);
  if (nonLus.length) {
    const lot = db().batch();
    nonLus.forEach((m) => lot.update(m.ref, { luParOrga: true }));
    await lot.commit();
  }
  return msgs.map((m) => ({ ...versSortie(m), participantId: m.participantId, nouveau: !m.luParOrga }));
}

export async function publierOrganisateur(sortieId: string, org: OrganisateurConnecte, texte: string, prevenir: boolean) {
  const sortie = normaliserSortie((await db().collection(COLLECTIONS.sorties).doc(sortieId).get()).data());
  if (!sortie) throw new ErreurDiscussion('Sortie introuvable.', 404);
  const t = nettoyer(texte);
  const nom = `${org.prenom || 'Organisateur'} (ANA)`;
  await col().add({
    sortieId,
    sortieDebut: sortie.debut,
    auteurType: 'organisateur',
    participantId: null,
    inscriptionId: null,
    uid: org.uid,
    nomAffiche: nom,
    texte: t,
    supprime: false,
    luParOrga: true,
    creeLe: Timestamp.now(),
  } satisfies MessageDiscussion);

  // Prévenir les inscrits par e-mail, avec un lien qui ouvre directement la discussion
  let prevenus = 0;
  let echecs = 0;
  if (prevenir) {
    const site = (process.env.SITE_URL || 'https://www.asso-ana.fr').replace(/\/$/, '');
    const ins = await db().collection(COLLECTIONS.inscriptions).where('sortieId', '==', sortieId).get();
    for (const d of ins.docs) {
      const i = d.data() as Inscription;
      if (i.statut === 'annulee' || i.participantId === 'efface') continue;
      const p = (await db().collection(COLLECTIONS.participants).doc(i.participantId).get()).data() as Participant | undefined;
      if (!p?.email) continue;
      const lien = `${site}/sortie?id=${encodeURIComponent(sortieId)}#discussion-${jetonPour(d.id)}`;
      try {
        await envoyerEmail({
          a: p.email,
          nom: `${p.prenom || ''} ${p.nom || ''}`.trim(),
          sujet: `Message de l'ANA : ${sortie.titre}`,
          html: mise_en_page(
            'Nouveau message sur votre sortie',
            `<p>Bonjour ${h(p.prenom || '')},</p>
<p>${h(nom)} a écrit dans la discussion de la sortie <strong>« ${h(sortie.titre)} »</strong> :</p>
<blockquote style="margin:12px 0;padding:12px 16px;background:#f5f0fd;border-radius:10px;white-space:pre-line">${h(t)}</blockquote>
<p><a href="${h(lien)}" style="display:inline-block;background:#9457E2;color:#fff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:999px">Voir la discussion et répondre</a></p>
<p style="font-size:13px;color:#6b5f80">Ce lien est personnel : ne le transférez pas.</p>`,
          ),
          texte: `Bonjour ${p.prenom || ''},\n\n${nom} a écrit dans la discussion de la sortie « ${sortie.titre} » :\n\n${t}\n\nVoir la discussion et répondre : ${lien}\n\nL'équipe de l'ANA`,
        });
        prevenus++;
      } catch (e) {
        echecs++;
        console.error('[discussion, e-mail]', e instanceof Error ? e.message : e);
      }
    }
  }
  await journaliser(org.uid, 'message_discussion', `sorties/${sortieId}`, { prevenus });
  return { prevenus, echecs };
}

/** Modération : le message est remplacé par « Message supprimé ». */
export async function modererMessage(messageId: string, uid: string) {
  const ref = col().doc(messageId);
  const m = (await ref.get()).data() as MessageDiscussion | undefined;
  if (!m) throw new ErreurDiscussion('Message introuvable.', 404);
  await ref.update({ supprime: true, texte: '', luParOrga: true });
  await journaliser(uid, 'moderation_message', `discussions/${messageId}`, { sortieId: m.sortieId, auteur: m.nomAffiche });
}

/** Messages de participants pas encore lus par un organisateur, regroupés par sortie. */
export async function messagesNonLus() {
  const snap = await col().where('luParOrga', '==', false).limit(300).get();
  const parSortie = new Map<string, number>();
  snap.docs.forEach((d) => {
    const s = (d.data() as MessageDiscussion).sortieId;
    parSortie.set(s, (parSortie.get(s) ?? 0) + 1);
  });
  const res: { sortieId: string; titre: string; nombre: number }[] = [];
  for (const [sortieId, nombre] of parSortie) {
    const s = normaliserSortie((await db().collection(COLLECTIONS.sorties).doc(sortieId).get()).data());
    res.push({ sortieId, titre: s?.titre ?? 'Sortie supprimée', nombre });
  }
  return res;
}

/* ---------------- Effacements ---------------- */

async function effacer(refs: DocumentReference[]) {
  for (let i = 0; i < refs.length; i += 400) {
    const lot = db().batch();
    refs.slice(i, i + 400).forEach((r) => lot.delete(r));
    await lot.commit();
  }
  return refs.length;
}

export async function effacerDiscussionSortie(sortieId: string) {
  return effacer((await col().where('sortieId', '==', sortieId).get()).docs.map((d) => d.ref));
}

/** Droit à l'effacement : les messages de la personne disparaissent. */
export async function effacerMessagesParticipant(participantId: string) {
  return effacer((await col().where('participantId', '==', participantId).get()).docs.map((d) => d.ref));
}

/** Purge : discussions des sorties terminées depuis plus de 3 mois. */
export async function purgerDiscussions() {
  const limite = Timestamp.fromMillis(Date.now() - CONSERVATION_JOURS * JOUR);
  return effacer((await col().where('sortieDebut', '<', limite).limit(400).get()).docs.map((d) => d.ref));
}

/** Pour l'export RGPD d'un participant. */
export async function messagesDuParticipant(participantId: string) {
  const snap = await col().where('participantId', '==', participantId).get();
  return snap.docs.map((d) => {
    const m = d.data() as MessageDiscussion;
    return { sortieId: m.sortieId, texte: m.supprime ? '(supprimé)' : m.texte, date: m.creeLe.toDate().toISOString() };
  });
}
