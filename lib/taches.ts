import 'server-only';
import { purgerDiscussions } from './discussions';
import { placerSortiesManquantes } from './carte';
import { envoyerRappelsReunions } from './reunions';
import { Timestamp } from 'firebase-admin/firestore';
import { texteParis } from './dates';
import { envoyerEmailUneFois, envoyerSmsUneFois, type ResultatEnvoi } from './envois';
import { db } from './firebase-admin';
import { lienPersonnel } from './inscriptions';
import { lireModele, remplir, texteVersHtml } from './messages';
import { COLLECTIONS, type CleModele, type Inscription, type Participant, type Sortie } from './modele';
import { lireParametres } from './parametres';
import { empreinte, jetonEvaluationPour, jetonPour } from './securite';
import { smsConfigure } from './sms';
import { effacerParticipant } from './suivi';
import { formaterDate, normaliserSortie } from './sorties';

/**
 * TÂCHES AUTOMATIQUES — appelées toutes les 15 minutes par un service de planification
 * (cron-job.org, gratuit) sur /api/taches. Chaque envoi n'a lieu qu'une fois
 * (voir lib/envois.ts) : on peut donc appeler cette page aussi souvent qu'on veut.
 *
 *  - Rappel la veille (e-mail + SMS si activés)   : entre 24 h et 2 h avant le début
 *  - Rappel H-1 (e-mail + SMS si activés)          : dans l'heure (75 min) qui précède
 *  - Questionnaire d'évaluation                     : X heures après le début (Paramètres, 3 h par défaut), entre 9 h et 21 h
 *  - SMS aux absents non signalés                   : le lendemain, entre 10 h et 19 h
 *  - « Autres sorties » aux personnes restées en attente : après le début, entre 9 h et 21 h
 *  - Purge RGPD                                     : une fois par jour
 *  - Carte des bons plans                           : place quelques lieux de sorties passées à chaque passage
 */

const H = 3_600_000;
const col = (nom: keyof typeof COLLECTIONS) => db().collection(COLLECTIONS[nom]);

function heureParis(): number {
  return Number(new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
}

function site(): string {
  return (process.env.SITE_URL || 'https://site-asso-ana.vercel.app').replace(/\/$/, '');
}

type Contexte = {
  p: Awaited<ReturnType<typeof lireParametres>>;
  maintenant: number;
  heure: number;
  journeeOk: boolean;
  smsOk: boolean;
  compter: (cle: string, r: ResultatEnvoi) => void;
  autresSorties: (saufId: string) => Promise<string>;
};

async function contexte(bilan: Record<string, number>): Promise<Contexte> {
  const p = await lireParametres();
  const heure = heureParis();
  let autresSortiesTexte: string | null = null;
  return {
    p,
    maintenant: Date.now(),
    heure,
    journeeOk: heure >= 9 && heure < 21,
    smsOk: p.smsActifs && smsConfigure(),
    compter: (cle, r) => {
      if (r === 'envoye' || r === 'echec') bilan[`${cle}_${r}`] = (bilan[`${cle}_${r}`] ?? 0) + 1;
    },
    autresSorties: async (saufId) => {
      if (autresSortiesTexte === null) {
        const snap = await col('sorties').where('debut', '>', Timestamp.now()).orderBy('debut').limit(10).get();
        autresSortiesTexte = snap.docs
          .map((d) => ({ id: d.id, s: normaliserSortie(d.data()) }))
          .filter((x): x is { id: string; s: Sortie } => Boolean(x.s?.publiee))
          .map((x) => `${x.id}\u0000• ${x.s.titre} – ${texteParis(x.s.debut.toDate())} – ${x.s.lieu}`)
          .join('\n');
      }
      const tout: string = autresSortiesTexte ?? '';
      return tout
        .split('\n')
        .filter((l) => l && !l.startsWith(`${saufId}\u0000`))
        .slice(0, 5)
        .map((l) => l.split('\u0000')[1])
        .join('\n');
    },
  };
}

export async function executerTaches() {
  const bilan: Record<string, number> = {};
  const ctx = await contexte(bilan);
  const sortiesSnap = await col('sorties')
    .where('debut', '>=', Timestamp.fromMillis(ctx.maintenant - 4 * 24 * H))
    .where('debut', '<=', Timestamp.fromMillis(ctx.maintenant + 30 * H))
    .get();
  for (const docS of sortiesSnap.docs) await traiterSortie(docS.id, docS.data(), ctx, false);
  const reunions = await envoyerRappelsReunions(ctx.maintenant);
  bilan.rappelsReunions = reunions.rappels;
  bilan.purge = await purgeQuotidienne(ctx.p.conservationMois);
  // Carte des bons plans : place les lieux des sorties passées qui ne le sont pas encore
  bilan.lieuxPlaces = (await placerSortiesManquantes().catch(() => ({ places: 0 }))).places;
  return { sortiesExaminees: sortiesSnap.size, ...bilan };
}

/**
 * Envoi immédiat du questionnaire d'une sortie terminée (bouton de l'espace organisateurs),
 * sans attendre le délai ni la plage horaire. Chaque personne ne le reçoit qu'une fois.
 */
export async function envoyerQuestionnairesMaintenant(sortieId: string) {
  const bilan: Record<string, number> = {};
  const ctx = await contexte(bilan);
  const doc = await col('sorties').doc(sortieId).get();
  const s = normaliserSortie(doc.data());
  if (!s) throw new Error('Sortie introuvable');
  if (s.debut.toMillis() > ctx.maintenant) {
    return { envoyes: 0, echecs: 0, message: "La sortie n'a pas encore commencé : le questionnaire ne peut être envoyé qu'après." };
  }
  await traiterSortie(sortieId, doc.data()!, ctx, true);
  return { envoyes: bilan.questionnaire_envoye ?? 0, echecs: bilan.questionnaire_echec ?? 0, message: null };
}

/** Tous les envois d'une sortie. `forcerQuestionnaire` : questionnaire seulement, tout de suite. */
async function traiterSortie(sortieId: string, data: Record<string, unknown>, ctx: Contexte, forcerQuestionnaire: boolean) {
  const { p, maintenant, heure, journeeOk, compter } = ctx;
  const s = normaliserSortie(data);
  if (!s) return;
  const debut = s.debut.toMillis();
  const avant = debut - maintenant; // > 0 : la sortie n'a pas commencé
  const apres = maintenant - debut;

  const insSnap = await col('inscriptions').where('sortieId', '==', sortieId).get();
  const inscriptions = insSnap.docs.map((d) => ({ id: d.id, ref: d.ref, i: d.data() as Inscription }));
  const ids = [...new Set(inscriptions.map((x) => x.i.participantId).filter((x) => x !== 'efface'))];
  const participants = new Map<string, Participant>();
  for (let k = 0; k < ids.length; k += 100) {
    const docs = await db().getAll(...ids.slice(k, k + 100).map((x) => col('participants').doc(x)));
    for (const d of docs) if (d.exists) participants.set(d.id, d.data() as Participant);
  }

  const { jour, heure: heureTexte } = formaterDate(s.debut.toDate());
  const limite = texteParis(new Date(debut - p.delaiAnnulationHeures * H));
  const variables = (pa: Participant, insId: string) => ({
    prenom: pa.prenom,
    titre: s.titre,
    date: jour,
    heure: heureTexte,
    lieu: s.lieu,
    consignes: s.consignes ? `Consignes : ${s.consignes}` : '',
    limite,
    lien: lienPersonnel(jetonPour(insId)),
    site: site(),
  });

  const email = async (cle: CleModele, x: { id: string }, pa: Participant, extra: Record<string, string> = {}) => {
    const m = await lireModele(cle);
    const v = { ...variables(pa, x.id), ...extra };
    const sujet = remplir(m.sujet ?? '', v);
    const texte = remplir(m.corps, v);
    compter(cle, await envoyerEmailUneFois(cle, x.id, { a: pa.email, nom: `${pa.prenom} ${pa.nom}`, sujet, texte, html: texteVersHtml(sujet, texte) }));
  };
  const sms = async (cle: CleModele, x: { id: string }, pa: Participant) => {
    if (!ctx.smsOk || !pa.telephone) return;
    const m = await lireModele(cle);
    compter(cle, await envoyerSmsUneFois(cle, x.id, pa.telephone, remplir(m.corps, variables(pa, x.id))));
  };
  const questionnaire = async (x: (typeof inscriptions)[number], pa: Participant) => {
    const jeton = jetonEvaluationPour(x.id);
    if (x.i.jetonEvaluationHash !== empreinte(jeton)) await x.ref.update({ jetonEvaluationHash: empreinte(jeton) });
    await email('questionnaire', x, pa, { lienEvaluation: `${site()}/evaluation#${jeton}` });
  };
  const peutEvaluer = (x: (typeof inscriptions)[number]) =>
    x.i.statut === 'confirmee' && !x.i.evaluee && x.i.presence !== 'absent_non_prevenu' && x.i.presence !== 'absent_prevenu';

  for (const x of inscriptions) {
    const pa = participants.get(x.i.participantId);
    if (!pa) continue;

    if (forcerQuestionnaire) {
      if (peutEvaluer(x)) await questionnaire(x, pa);
      continue;
    }

    if (x.i.statut === 'confirmee') {
      // Rappel la veille (pas pour les inscriptions de dernière minute)
      if (avant > 2 * H && avant <= 24 * H && x.i.creeLe.toMillis() < debut - 20 * H) {
        await email('rappel_veille', x, pa);
        await sms('sms_rappel_veille', x, pa);
      }
      // Rappel H-1
      if (avant > 0 && avant <= 1.25 * H) {
        await email('rappel_h1', x, pa);
        await sms('sms_rappel_h1', x, pa);
      }
      // SMS du lendemain aux absents non signalés
      if (x.i.presence === 'absent_non_prevenu' && apres >= 18 * H && apres <= 4 * 24 * H && heure >= 10 && heure < 19) {
        await sms('sms_absent', x, pa);
      }
    }
    // Questionnaire après la sortie (pas aux absents), délai réglable dans Paramètres
    if (peutEvaluer(x) && apres >= p.delaiQuestionnaireHeures * H && apres <= 4 * 24 * H && journeeOk) {
      await questionnaire(x, pa);
    }
    // Personnes restées en liste d'attente : proposer d'autres sorties
    if (x.i.statut === 'attente' && p.envoyerAutresSorties && apres >= 0 && apres <= 4 * 24 * H && journeeOk) {
      const liste = await ctx.autresSorties(sortieId);
      if (liste) await email('autres_sorties', x, pa, { autresSorties: liste });
    }
  }
}

/** Purge RGPD, une fois par jour. Renvoie le nombre d'éléments supprimés. */
async function purgeQuotidienne(conservationMois: number): Promise<number> {
  const ref = col('parametres').doc('taches');
  const aujourdhui = new Date().toISOString().slice(0, 10);
  const fait = await db().runTransaction(async (tx) => {
    const d = await tx.get(ref);
    if (d.data()?.dernierePurge === aujourdhui) return true;
    tx.set(ref, { dernierePurge: aujourdhui }, { merge: true });
    return false;
  });
  if (fait) return 0;

  let n = 0;
  const maintenant = Date.now();
  // 1. Participants sans activité depuis la durée de conservation
  const limite = Timestamp.fromMillis(maintenant - conservationMois * 30.44 * 24 * H);
  const anciens = await col('participants').where('derniereActivite', '<', limite).limit(50).get();
  for (const d of anciens.docs) {
    await effacerParticipant(d.id, 'purge_automatique');
    n++;
  }
  // 2. Compteurs anti-robots expirés, envois et journal de plus de 12 mois
  const unAn = Timestamp.fromMillis(maintenant - 365 * 24 * H);
  const lots = await Promise.all([
    col('limites').where('expireLe', '<', Timestamp.now()).limit(400).get(),
    col('envois').where('creeLe', '<', unAn).limit(400).get(),
    col('journalAudit').where('creeLe', '<', unAn).limit(400).get(),
  ]);
  n += await purgerDiscussions().catch(() => 0);
  for (const snap of lots) {
    if (snap.empty) continue;
    const lot = db().batch();
    snap.docs.forEach((d) => lot.delete(d.ref));
    await lot.commit();
    n += snap.size;
  }
  return n;
}
