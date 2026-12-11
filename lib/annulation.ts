import 'server-only';
import { Timestamp, type DocumentReference } from 'firebase-admin/firestore';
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
    public code: 'introuvable' | 'deja_annulee' | 'delai_depasse' | 'sortie_passee',
    message: string,
  ) {
    super(message);
  }
}

/**
 * Annulation par le participant, depuis son lien personnel.
 * - Place confirmée : possible jusqu'à H-4 (délai réglable), vérifié ici par le serveur.
 * - Liste d'attente : possible jusqu'au début de la sortie.
 * Si une place confirmée se libère, la première personne de la liste d'attente
 * est promue dans la MÊME transaction (selon le réglage "modePromotionTardive").
 */
export async function annulerParJeton(jeton: string) {
  const base = db();
  const trouve = await base
    .collection(COLLECTIONS.inscriptions)
    .where('jetonHash', '==', empreinte(jeton))
    .limit(1)
    .get();
  const docTrouve = trouve.docs[0];
  if (!docTrouve) throw new ErreurAnnulation('introuvable', 'Inscription introuvable.');
  const refIns = docTrouve.ref;
  const p = await lireParametres();

  const r = await base.runTransaction(async (tx) => {
    // ---- Lectures ----
    const ins = (await tx.get(refIns)).data() as Inscription;
    const refSortie = base.collection(COLLECTIONS.sorties).doc(ins.sortieId);
    const [docSortie, attente, docAnnulant] = await Promise.all([
      tx.get(refSortie),
      tx.get(
        base
          .collection(COLLECTIONS.inscriptions)
          .where('sortieId', '==', ins.sortieId)
          .where('statut', '==', 'attente'),
      ),
      tx.get(base.collection(COLLECTIONS.participants).doc(ins.participantId)),
    ]);
    const sortie = normaliserSortie(docSortie.data());
    if (!sortie) throw new ErreurAnnulation('introuvable', 'Sortie introuvable.');
    if (ins.statut === 'annulee') {
      throw new ErreurAnnulation('deja_annulee', 'Cette inscription est déjà annulée.');
    }

    const maintenant = Date.now();
    const debut = sortie.debut.toMillis();
    const limite = debut - p.delaiAnnulationHeures * 3_600_000;
    if (maintenant >= debut) {
      throw new ErreurAnnulation('sortie_passee', 'Cette sortie a déjà commencé.');
    }
    if (ins.statut === 'confirmee' && maintenant >= limite) {
      throw new ErreurAnnulation(
        'delai_depasse',
        `Le délai d'annulation en ligne est dépassé (${p.delaiAnnulationHeures} heures avant le début). Merci de prévenir l'association à ${CONTACT}.`,
      );
    }

    // Qui récupère la place libérée ?
    let promue: { ref: DocumentReference; data: Inscription } | null = null;
    if (ins.statut === 'confirmee') {
      const autorise =
        p.modePromotionTardive === 'automatique' ||
        (p.modePromotionTardive === 'arret_h4' && maintenant < limite);
      if (autorise) {
        promue =
          attente.docs
            .map((d) => ({ ref: d.ref, data: d.data() as Inscription }))
            .sort((a, b) => (a.data.rangAttente ?? 0) - (b.data.rangAttente ?? 0))[0] ?? null;
      }
    }
    const docPromu = promue
      ? await tx.get(base.collection(COLLECTIONS.participants).doc(promue.data.participantId))
      : null;

    // ---- Écritures ----
    const ts = Timestamp.now();
    tx.update(refIns, { statut: 'annulee', annuleeLe: ts, annuleePar: 'participant', rangAttente: null });
    if (docAnnulant.exists) tx.update(docAnnulant.ref, { derniereActivite: ts });

    const maj: Record<string, unknown> = { modifieLe: ts };
    let nbConfirmes = sortie.nbConfirmes;
    let nbAttente = sortie.nbAttente;
    if (ins.statut === 'attente') {
      nbAttente = Math.max(0, nbAttente - 1);
    } else if (promue) {
      // la place passe directement à la personne suivante : nbConfirmes ne bouge pas
      tx.update(promue.ref, { statut: 'confirmee', rangAttente: null, promueLe: ts });
      nbAttente = Math.max(0, nbAttente - 1);
    } else {
      nbConfirmes = Math.max(0, nbConfirmes - 1);
    }
    maj.nbConfirmes = nbConfirmes;
    maj.nbAttente = nbAttente;
    tx.update(refSortie, maj);

    return {
      statutAvant: ins.statut,
      annulant: docAnnulant.data() as Participant | undefined,
      promue: promue && docPromu?.exists ? { id: promue.ref.id, participant: docPromu.data() as Participant } : null,
      sortie: versPublic(ins.sortieId, { ...sortie, nbConfirmes, nbAttente }),
    };
  });

  // ---- E-mails (un échec d'envoi n'annule rien) ----
  if (r.annulant) {
    await envoyerEmailUneFois('annulation', refIns.id, {
      a: r.annulant.email,
      nom: `${r.annulant.prenom} ${r.annulant.nom}`,
      ...emailAnnulation(r.annulant.prenom, r.sortie),
    });
  }
  if (r.promue) {
    await envoyerEmailUneFois('promotion', r.promue.id, {
      a: r.promue.participant.email,
      nom: `${r.promue.participant.prenom} ${r.promue.participant.nom}`,
      ...emailPromotion(r.promue.participant.prenom, r.sortie, lienPersonnel(jetonPour(r.promue.id)), p.delaiAnnulationHeures),
    });
  }

  return { sortie: r.sortie, placeTransmise: r.promue !== null };
}

function blocSortie(s: SortiePublique): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:16px 0;background:#f5f0fd;border-radius:12px;width:100%"><tr><td style="padding:16px">
<strong style="font-size:17px">${h(s.titre)}</strong><br>
📅 ${h(s.dateTexte)} à ${h(s.heureTexte)}<br>
📍 ${h(s.lieu)}
</td></tr></table>`;
}

function emailAnnulation(prenom: string, s: SortiePublique) {
  return {
    sujet: `Annulation confirmée : ${s.titre}`,
    html: mise_en_page(
      'Annulation confirmée',
      `<p>Bonjour ${h(prenom)},</p>
<p>Votre inscription à cette sortie est bien annulée. Merci de nous avoir prévenus : votre place va pouvoir profiter à quelqu'un d'autre.</p>
${blocSortie(s)}
<p>Au plaisir de vous retrouver lors d'une prochaine sortie !</p>
<p>L'équipe de l'ANA</p>`,
    ),
    texte: `Bonjour ${prenom},

Votre inscription à « ${s.titre} » (${s.dateTexte} à ${s.heureTexte}) est bien annulée. Merci de nous avoir prévenus : votre place va pouvoir profiter à quelqu'un d'autre.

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
