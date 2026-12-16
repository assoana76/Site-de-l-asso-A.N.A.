import 'server-only';
import { effacerMessagesParticipant, messagesDuParticipant } from './discussions';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { journaliser } from './journal';
import {
  COLLECTIONS,
  type CommentaireInterne,
  type DecisionListeRouge,
  type Inscription,
  type Participant,
  type Presence,
} from './modele';
import { lireParametres } from './parametres';
import { normaliserSortie } from './sorties';

/**
 * Suivi des participants : pointage, absences, liste rouge, commentaires internes,
 * décisions motivées et droits RGPD. Tout est réservé aux organisateurs.
 * La liste rouge est une ALERTE : aucune suspension n'est jamais automatique.
 */

export class ErreurSuivi extends Error {}

const col = (nom: keyof typeof COLLECTIONS) => db().collection(COLLECTIONS[nom]);

/** Pointage : présent, absent prévenu, absent non prévenu (ou effacer le pointage). */
export async function pointer(inscriptionId: string, presence: Presence | null, uid: string) {
  const ref = col('inscriptions').doc(inscriptionId);
  const doc = await ref.get();
  const ins = doc.data() as Inscription | undefined;
  if (!ins) throw new ErreurSuivi('Inscription introuvable.');
  if (ins.statut !== 'confirmee' && presence !== null) {
    throw new ErreurSuivi("Seules les inscriptions confirmées peuvent être pointées.");
  }
  await ref.update({ presence, pointeLe: presence ? Timestamp.now() : null, pointePar: presence ? uid : null });
  await journaliser(uid, 'pointage', `inscriptions/${inscriptionId}`, { avant: ins.presence, apres: presence });
  const absences = await recalculerAbsences(ins.participantId);
  if (presence === 'present') {
    await col('participants').doc(ins.participantId).update({ derniereActivite: Timestamp.now() }).catch(() => {});
  }
  return { absences };
}

/** Recompte les absences non prévenues et met à jour l'alerte « liste rouge ». */
export async function recalculerAbsences(participantId: string): Promise<number> {
  const p = await lireParametres();
  const snap = await col('inscriptions')
    .where('participantId', '==', participantId)
    .where('presence', '==', 'absent_non_prevenu')
    .get();
  const n = snap.size;
  const ref = col('participants').doc(participantId);
  const doc = await ref.get();
  const part = doc.data() as (Participant & { absencesAuMomentLevee?: number | null }) | undefined;
  if (!part) return n;
  const leveeA = part.absencesAuMomentLevee ?? -1;
  const rouge = n >= p.seuilListeRouge && n > leveeA;
  await ref.update({
    absencesNonPrevenues: n,
    listeRouge: rouge,
    listeRougeDepuis: rouge ? part.listeRougeDepuis ?? Timestamp.now() : null,
  });
  return n;
}

/** Liste des participants (recherche par nom, prénom, e-mail ou téléphone). */
export async function listerParticipants(recherche: string) {
  const snap = await col('participants').orderBy('derniereActivite', 'desc').limit(3000).get();
  const q = recherche.trim().toLowerCase();
  return snap.docs
    .map((d) => {
      const p = d.data() as Participant;
      return {
        id: d.id,
        prenom: p.prenom,
        nom: p.nom,
        email: p.email,
        telephone: p.telephone,
        absences: p.absencesNonPrevenues ?? 0,
        listeRouge: Boolean(p.listeRouge),
        suspenduJusquau: p.suspenduJusquau?.toDate().toISOString() ?? null,
        derniereActivite: p.derniereActivite?.toDate().toISOString() ?? null,
      };
    })
    .filter((p) => !q || `${p.prenom} ${p.nom} ${p.email} ${p.telephone}`.toLowerCase().includes(q));
}

/** Fiche complète d'un participant : historique, commentaires, décisions. */
export async function ficheParticipant(id: string) {
  const doc = await col('participants').doc(id).get();
  if (!doc.exists) return null;
  const p = doc.data() as Participant & { absencesAuMomentLevee?: number | null };
  const [ins, coms, decs] = await Promise.all([
    col('inscriptions').where('participantId', '==', id).get(),
    col('commentairesInternes').where('participantId', '==', id).get(),
    col('decisionsListeRouge').where('participantId', '==', id).get(),
  ]);
  const idsSorties = [...new Set(ins.docs.map((d) => (d.data() as Inscription).sortieId))];
  const sorties = new Map<string, { titre: string; debut: string }>();
  if (idsSorties.length) {
    const docs = await db().getAll(...idsSorties.map((s) => col('sorties').doc(s)));
    for (const d of docs) {
      const s = normaliserSortie(d.data());
      if (s) sorties.set(d.id, { titre: s.titre, debut: s.debut.toDate().toISOString() });
    }
  }
  const auteurs = await nomsOrganisateurs();
  const iso = (t: Timestamp | null | undefined) => t?.toDate().toISOString() ?? null;
  return {
    id,
    prenom: p.prenom,
    nom: p.nom,
    email: p.email,
    telephone: p.telephone,
    absences: p.absencesNonPrevenues ?? 0,
    listeRouge: Boolean(p.listeRouge),
    listeRougeDepuis: iso(p.listeRougeDepuis),
    suspenduJusquau: iso(p.suspenduJusquau),
    creeLe: iso(p.creeLe),
    derniereActivite: iso(p.derniereActivite),
    historique: ins.docs
      .map((d) => {
        const i = d.data() as Inscription;
        return {
          id: d.id,
          sortieId: i.sortieId,
          sortie: sorties.get(i.sortieId)?.titre ?? '(sortie supprimée)',
          debut: sorties.get(i.sortieId)?.debut ?? null,
          statut: i.statut,
          presence: i.presence,
          inscritLe: iso(i.creeLe),
          annuleeLe: iso(i.annuleeLe),
          annuleePar: i.annuleePar,
          promueLe: iso(i.promueLe),
          engagementAccepteLe: iso(i.acceptation?.accepteLe),
          versionModalites: i.acceptation?.versionTexte ?? null,
        };
      })
      .sort((a, b) => (b.debut ?? '').localeCompare(a.debut ?? '')),
    commentaires: coms.docs
      .map((d) => {
        const c = d.data() as CommentaireInterne;
        return {
          id: d.id,
          texte: c.texte,
          sortieId: c.sortieId,
          sortie: sorties.get(c.sortieId)?.titre ?? '',
          auteur: auteurs.get(c.auteurUid) ?? '?',
          creeLe: iso(c.creeLe),
        };
      })
      .sort((a, b) => (b.creeLe ?? '').localeCompare(a.creeLe ?? '')),
    decisions: decs.docs
      .map((d) => {
        const c = d.data() as DecisionListeRouge;
        return {
          id: d.id,
          decision: c.decision,
          motif: c.motif,
          suspensionJusquau: iso(c.suspensionJusquau),
          auteur: auteurs.get(c.auteurUid) ?? '?',
          creeLe: iso(c.creeLe),
        };
      })
      .sort((a, b) => (b.creeLe ?? '').localeCompare(a.creeLe ?? '')),
  };
}

export async function nomsOrganisateurs(): Promise<Map<string, string>> {
  const snap = await col('organisateurs').get();
  return new Map(snap.docs.map((d) => [d.id, String(d.data().prenom ?? '?')]));
}

/** Commentaire interne : factuel, daté, rattaché à une sortie. */
export async function ajouterCommentaire(participantId: string, sortieId: string, texte: string, uid: string) {
  const c: CommentaireInterne = { participantId, sortieId, texte, auteurUid: uid, creeLe: Timestamp.now() };
  const ref = await col('commentairesInternes').add(c);
  await journaliser(uid, 'commentaire_interne', `participants/${participantId}`, { commentaire: ref.id, sortieId });
  return ref.id;
}

export async function supprimerCommentaire(id: string, uid: string) {
  await col('commentairesInternes').doc(id).delete();
  await journaliser(uid, 'suppression_commentaire', `commentairesInternes/${id}`);
}

/** Décision motivée sur un participant (liste rouge). */
export async function enregistrerDecision(
  participantId: string,
  decision: DecisionListeRouge['decision'],
  motif: string,
  suspensionJusquau: Date | null,
  uid: string,
) {
  const ref = col('participants').doc(participantId);
  const doc = await ref.get();
  if (!doc.exists) throw new ErreurSuivi('Participant introuvable.');
  if (decision === 'suspension' && (!suspensionJusquau || suspensionJusquau.getTime() <= Date.now())) {
    throw new ErreurSuivi('Indiquez une date de fin de suspension dans le futur.');
  }
  const d: DecisionListeRouge = {
    participantId,
    decision,
    motif,
    suspensionJusquau: decision === 'suspension' && suspensionJusquau ? Timestamp.fromDate(suspensionJusquau) : null,
    auteurUid: uid,
    creeLe: Timestamp.now(),
  };
  await col('decisionsListeRouge').add(d);
  if (decision === 'suspension') {
    await ref.update({ suspenduJusquau: d.suspensionJusquau });
  } else if (decision === 'levee') {
    const p = doc.data() as Participant;
    await ref.update({
      suspenduJusquau: null,
      listeRouge: false,
      listeRougeDepuis: null,
      absencesAuMomentLevee: p.absencesNonPrevenues ?? 0,
    });
  }
  await journaliser(uid, 'decision_liste_rouge', `participants/${participantId}`, { decision, motif });
}

/** Rectification des coordonnées (droit de rectification). */
export async function rectifier(participantId: string, d: { prenom?: string; nom?: string; telephone?: string }, uid: string) {
  await col('participants').doc(participantId).update(d);
  await journaliser(uid, 'rectification', `participants/${participantId}`, { champs: Object.keys(d) });
}

/** Export des données d'une personne (droit d'accès), en JSON. */
export async function exporterParticipant(participantId: string, uid: string) {
  const fiche = await ficheParticipant(participantId);
  if (!fiche) throw new ErreurSuivi('Participant introuvable.');
  await journaliser(uid, 'export_participant', `participants/${participantId}`);
  return {
    exporteLe: new Date().toISOString(),
    association: 'A.N.A. – Accueil des Nouveaux Arrivants',
    ...fiche,
    messagesDiscussions: await messagesDuParticipant(participantId),
  };
}

/**
 * Effacement (droit à l'effacement ou fin de la durée de conservation).
 * Les inscriptions sont conservées SANS lien avec la personne, pour les statistiques.
 */
export async function effacerParticipant(participantId: string, uid: string | 'purge_automatique') {
  const base = db();
  await effacerMessagesParticipant(participantId);
  const doc = await col('participants').doc(participantId).get();
  const p = doc.data() as Participant | undefined;
  const [ins, coms, decs] = await Promise.all([
    col('inscriptions').where('participantId', '==', participantId).get(),
    col('commentairesInternes').where('participantId', '==', participantId).get(),
    col('decisionsListeRouge').where('participantId', '==', participantId).get(),
  ]);
  const envois = p
    ? await col('envois').where('destinataire', 'in', [p.email, p.telephone].filter(Boolean)).get()
    : null;

  const refs = [
    ...coms.docs.map((d) => d.ref),
    ...decs.docs.map((d) => d.ref),
    ...(envois?.docs.map((d) => d.ref) ?? []),
  ];
  let lot = base.batch();
  let n = 0;
  const vider = async () => {
    if (n) await lot.commit();
    lot = base.batch();
    n = 0;
  };
  for (const r of refs) {
    lot.delete(r);
    if (++n >= 400) await vider();
  }
  for (const d of ins.docs) {
    lot.update(d.ref, { participantId: 'efface', jetonHash: FieldValue.delete(), jetonEvaluationHash: null });
    if (++n >= 400) await vider();
  }
  lot.delete(col('participants').doc(participantId));
  n++;
  await vider();
  await journaliser(uid, 'effacement_participant', 'participants/(effacé)', {
    inscriptionsAnonymisees: ins.size,
  });
}
