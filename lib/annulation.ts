import 'server-only';
import { Timestamp, type DocumentReference, type Transaction } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { h, mise_en_page } from './email';
import { envoyerEmailUneFois } from './envois';
import { lienPersonnel } from './inscriptions';
import { COLLECTIONS, type Inscription, type Participant } from './modele';
import { lireParametres } from './parametres';
import { empreinte, jetonPour } from './securite';
import { normaliserSortie, versPublic, type SortiePublique } from './sorties';

const CONTACT = 'assoana76@gmail.com';

export class ErreurAnnulation extends Error {
  constructor(
    public code: 'introuvable' | 'deja_annulee' | 'delai_depasse' | 'sortie_passee' | 'pas_de_place',
    message: string,
  ) {
    super(message);
  }
}

type Promue = { id: string; participant: Participant };

/** Annulation par le participant, depuis son lien personnel. */
export async function annulerParJeton(jeton: string) {
  const trouve = await db()
    .collection(COLLECTIONS.inscriptions)
    .where('jetonHash', '==', empreinte(jeton))
    .limit(1)
    .get();
  const doc = trouve.docs[0];
  if (!doc) throw new ErreurAnnulation('introuvable', 'Inscription introuvable.');
  return annulerInscription(doc.id, 'participant');
}

/**
 * Annule une inscription et, si une place confirmée se libère, la donne à la première
 * personne de la liste d'attente, dans la MÊME transaction.
 * - Participant : place confirmée annulable jusqu'à H-4, liste d'attente jusqu'au début.
 * - Organisateur : peut annuler à tout moment (empêchement signalé, erreur…).
 */
export async function annulerInscription(inscriptionId: string, par: 'participant' | 'organisateur') {
  const base = db();
  const refIns = base.collection(COLLECTIONS.inscriptions).doc(inscriptionId);
  const p = await lireParametres();

  const r = await base.runTransaction(async (tx) => {
    // ---- Lectures ----
    const docIns = await tx.get(refIns);
    if (!docIns.exists) throw new ErreurAnnulation('introuvable', 'Inscription introuvable.');
    const ins = docIns.data() as Inscription;
    const refSortie = base.collection(COLLECTIONS.sorties).doc(ins.sortieId);
    const [docSortie, attente, docAnnulant] = await Promise.all([
      tx.get(refSortie),
      lireAttente(tx, ins.sortieId),
      tx.get(base.collection(COLLECTIONS.participants).doc(ins.participantId)),
    ]);
    const sortie = normaliserSortie(docSortie.data());
    if (!sortie) throw new ErreurAnnulation('introuvable', 'Sortie introuvable.');
    if (ins.statut === 'annulee') throw new ErreurAnnulation('deja_annulee', 'Cette inscription est déjà annulée.');

    const maintenant = Date.now();
    const debut = sortie.debut.toMillis();
    const limite = debut - p.delaiAnnulationHeures * 3_600_000;
    if (par === 'participant') {
      if (maintenant >= debut) throw new ErreurAnnulation('sortie_passee', 'Cette sortie a déjà commencé.');
      if (ins.statut === 'confirmee' && maintenant >= limite) {
        throw new ErreurAnnulation(
          'delai_depasse',
          `Le délai d'annulation en ligne est dépassé (${p.delaiAnnulationHeures} heures avant le début). Merci de prévenir l'association à ${CONTACT}.`,
        );
      }
    }

    // Qui récupère la place libérée ? (jamais après le début de la sortie)
    let suivant: { ref: DocumentReference; data: Inscription } | null = null;
    if (ins.statut === 'confirmee' && maintenant < debut) {
      const autorise =
        p.modePromotionTardive === 'automatique' ||
        (p.modePromotionTardive === 'arret_h4' && maintenant < limite);
      // si la sortie était en surnombre (places réduites), on ne promeut personne
      if (autorise && sortie.nbConfirmes <= sortie.places) suivant = attente[0] ?? null;
    }
    const docPromu = suivant
      ? await tx.get(base.collection(COLLECTIONS.participants).doc(suivant.data.participantId))
      : null;

    // ---- Écritures ----
    const ts = Timestamp.now();
    tx.update(refIns, { statut: 'annulee', annuleeLe: ts, annuleePar: par, rangAttente: null });
    if (docAnnulant.exists && par === 'participant') tx.update(docAnnulant.ref, { derniereActivite: ts });

    let nbConfirmes = sortie.nbConfirmes;
    let nbAttente = sortie.nbAttente;
    if (ins.statut === 'attente') {
      nbAttente = Math.max(0, nbAttente - 1);
    } else if (suivant) {
      tx.update(suivant.ref, { statut: 'confirmee', rangAttente: null, promueLe: ts });
      nbAttente = Math.max(0, nbAttente - 1); // la place passe directement : nbConfirmes ne bouge pas
    } else {
      nbConfirmes = Math.max(0, nbConfirmes - 1);
    }
    tx.update(refSortie, { nbConfirmes, nbAttente, modifieLe: ts });

    return {
      annulant: docAnnulant.data() as Participant | undefined,
      promue: suivant && docPromu?.exists ? ({ id: suivant.ref.id, participant: docPromu.data() as Participant } as Promue) : null,
      sortie: versPublic(ins.sortieId, { ...sortie, nbConfirmes, nbAttente }),
    };
  });

  if (r.annulant) {
    await envoyerEmailUneFois('annulation', inscriptionId, {
      a: r.annulant.email,
      nom: `${r.annulant.prenom} ${r.annulant.nom}`,
      ...emailAnnulation(r.annulant.prenom, r.sortie, par),
    });
  }
  if (r.promue) await notifierPromotion(r.promue, r.sortie, p.delaiAnnulationHeures);
  return { sortie: r.sortie, placeTransmise: r.promue !== null };
}

/** Liste d'attente d'une sortie, dans l'ordre d'arrivée. */
async function lireAttente(tx: Transaction, sortieId: string) {
  const snap = await tx.get(
    db().collection(COLLECTIONS.inscriptions).where('sortieId', '==', sortieId).where('statut', '==', 'attente'),
  );
  return snap.docs
    .map((d) => ({ ref: d.ref, data: d.data() as Inscription }))
    .sort((a, b) => (a.data.rangAttente ?? 0) - (b.data.rangAttente ?? 0));
}

/**
 * Remplit les places libres avec la liste d'attente (après une augmentation du nombre
 * de places, ou à la demande d'un organisateur). Si `inscriptionId` est donné,
 * seule cette personne est promue (mode "manuel").
 */
export async function promouvoir(sortieId: string, inscriptionId?: string) {
  const base = db();
  const refSortie = base.collection(COLLECTIONS.sorties).doc(sortieId);
  const p = await lireParametres();

  const r = await base.runTransaction(async (tx) => {
    const [docSortie, attente] = await Promise.all([tx.get(refSortie), lireAttente(tx, sortieId)]);
    const sortie = normaliserSortie(docSortie.data());
    if (!sortie) throw new ErreurAnnulation('introuvable', 'Sortie introuvable.');
    if (sortie.debut.toMillis() <= Date.now()) {
      throw new ErreurAnnulation('sortie_passee', 'La sortie a déjà commencé.');
    }
    const libres = Math.max(0, sortie.places - sortie.nbConfirmes);
    let choisis = inscriptionId ? attente.filter((a) => a.ref.id === inscriptionId) : attente.slice(0, libres);
    if (inscriptionId) {
      if (!choisis.length) throw new ErreurAnnulation('introuvable', "Cette personne n'est pas en liste d'attente.");
      if (libres < 1) throw new ErreurAnnulation('pas_de_place', 'Aucune place libre : augmentez le nombre de places ou annulez une inscription.');
    }
    choisis = choisis.slice(0, libres);
    const participants = await Promise.all(
      choisis.map((c) => tx.get(base.collection(COLLECTIONS.participants).doc(c.data.participantId))),
    );

    const ts = Timestamp.now();
    for (const c of choisis) tx.update(c.ref, { statut: 'confirmee', rangAttente: null, promueLe: ts });
    const nbConfirmes = sortie.nbConfirmes + choisis.length;
    const nbAttente = Math.max(0, sortie.nbAttente - choisis.length);
    if (choisis.length) tx.update(refSortie, { nbConfirmes, nbAttente, modifieLe: ts });

    return {
      sortie: versPublic(sortieId, { ...sortie, nbConfirmes, nbAttente }),
      promues: choisis
        .map((c, i) => (participants[i].exists ? { id: c.ref.id, participant: participants[i].data() as Participant } : null))
        .filter((x): x is Promue => x !== null),
    };
  });

  for (const pr of r.promues) await notifierPromotion(pr, r.sortie, p.delaiAnnulationHeures);
  return { nombre: r.promues.length };
}

async function notifierPromotion(pr: Promue, s: SortiePublique, delai: number) {
  await envoyerEmailUneFois('promotion', pr.id, {
    a: pr.participant.email,
    nom: `${pr.participant.prenom} ${pr.participant.nom}`,
    ...emailPromotion(pr.participant.prenom, s, lienPersonnel(jetonPour(pr.id)), delai),
  });
}

function blocSortie(s: SortiePublique): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:16px 0;background:#f5f0fd;border-radius:12px;width:100%"><tr><td style="padding:16px">
<strong style="font-size:17px">${h(s.titre)}</strong><br>
📅 ${h(s.dateTexte)} à ${h(s.heureTexte)}<br>
📍 ${h(s.lieu)}
</td></tr></table>`;
}

function emailAnnulation(prenom: string, s: SortiePublique, par: 'participant' | 'organisateur') {
  const phrase =
    par === 'participant'
      ? "Votre inscription à cette sortie est bien annulée. Merci de nous avoir prévenus : votre place va pouvoir profiter à quelqu'un d'autre."
      : "Votre inscription à cette sortie a été annulée par l'équipe organisatrice. Pour toute question, écrivez-nous à " + CONTACT + '.';
  return {
    sujet: `Annulation confirmée : ${s.titre}`,
    html: mise_en_page(
      'Annulation confirmée',
      `<p>Bonjour ${h(prenom)},</p>
<p>${h(phrase)}</p>
${blocSortie(s)}
<p>Au plaisir de vous retrouver lors d'une prochaine sortie !</p>
<p>L'équipe de l'ANA</p>`,
    ),
    texte: `Bonjour ${prenom},

${phrase}

${s.titre} – ${s.dateTexte} à ${s.heureTexte}

Au plaisir de vous retrouver lors d'une prochaine sortie !
L'équipe de l'ANA`,
  };
}

function emailPromotion(prenom: string, s: SortiePublique, lien: string, delai: number) {
  const regle = `Si vous avez un empêchement, vous pouvez annuler jusqu'à ${delai} heures avant le début à l'aide de votre lien personnel. Au-delà, merci de prévenir l'association à ${CONTACT}.`;
  return {
    sujet: `Une place s'est libérée : vous êtes inscrit(e) à ${s.titre}`,
    html: mise_en_page(
      "Bonne nouvelle : une place s'est libérée !",
      `<p>Bonjour ${h(prenom)},</p>
<p>Vous étiez sur la liste d'attente : une place s'est libérée et <strong>vous êtes maintenant inscrit(e)</strong>.</p>
${blocSortie(s)}
<p>${h(regle)}</p>
<p style="text-align:center;margin:24px 0"><a href="${h(lien)}" style="background:#FFF34C;color:#2b2140;padding:14px 24px;border-radius:999px;font-weight:bold;text-decoration:none;display:inline-block">Gérer mon inscription</a></p>
<p>À bientôt,<br>L'équipe de l'ANA</p>`,
    ),
    texte: `Bonjour ${prenom},

Vous étiez sur la liste d'attente : une place s'est libérée et vous êtes maintenant inscrit(e) à « ${s.titre} » (${s.dateTexte} à ${s.heureTexte}, ${s.lieu}).

${regle}

Gérer mon inscription : ${lien}

À bientôt,
L'équipe de l'ANA`,
  };
}
