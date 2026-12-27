import 'server-only';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { COLLECTIONS, type Evaluation, type Inscription } from './modele';
import { empreinte } from './securite';
import { journaliser } from './journal';
import { normaliserSortie, versPublic } from './sorties';

/**
 * Évaluations après les sorties (cahier des charges §5).
 * Questions 1 à 8 obligatoires ; 9 à 15 facultatives, choisies par sortie.
 * Les notes agrégées peuvent être publiques ; les textes restent privés.
 */

export const NOTES_OBLIGATOIRES = [
  { id: 'globale', libelle: 'Note globale de la sortie' },
  { id: 'conformiteAnnonce', libelle: "La sortie correspondait-elle à l'annonce ?" },
  { id: 'organisation', libelle: "Qualité de l'organisation" },
  { id: 'ambiance', libelle: 'Ambiance dans le groupe' },
  { id: 'accueil', libelle: "Accueil et encadrement de l'association" },
] as const;

export const QUESTIONS_FACULTATIVES = [
  { id: 'qualitePrix', libelle: 'Rapport qualité-prix', type: 'etoiles' },
  { id: 'duree', libelle: 'La durée était-elle adaptée ?', type: 'choix', choix: { trop_courte: 'Trop courte', adaptee: 'Adaptée', trop_longue: 'Trop longue' } },
  { id: 'difficulte', libelle: 'La difficulté était-elle adaptée ?', type: 'choix', choix: { trop_facile: 'Trop facile', adaptee: 'Adaptée', trop_difficile: 'Trop difficile' } },
  {
    id: 'connu',
    libelle: 'Comment avez-vous connu la sortie ?',
    type: 'multiple',
    choix: { facebook: 'Facebook', meet5: 'Meet5', leizup: 'Leizup', site: "Site de l'ANA", bouche_a_oreille: 'Bouche-à-oreille', mairie: 'Mairie', autre: 'Autre' },
  },
  { id: 'similaire', libelle: 'Participeriez-vous à une sortie similaire ?', type: 'choix', choix: { oui: 'Oui', peut_etre: 'Peut-être', non: 'Non' } },
  { id: 'souhaits', libelle: 'Quelles sorties souhaiteriez-vous ?', type: 'texte' },
  { id: 'remarques', libelle: 'Autres remarques', type: 'texte' },
] as const;

export class ErreurEvaluation extends Error {}

const col = (nom: keyof typeof COLLECTIONS) => db().collection(COLLECTIONS[nom]);

async function trouverParJeton(jeton: string) {
  const snap = await col('inscriptions').where('jetonEvaluationHash', '==', empreinte(jeton)).limit(1).get();
  return snap.docs[0] ?? null;
}

/** Données affichées sur la page du questionnaire. */
export async function lireQuestionnaire(jeton: string) {
  const doc = await trouverParJeton(jeton);
  if (!doc) return null;
  const ins = doc.data() as Inscription;
  const sortie = normaliserSortie((await col('sorties').doc(ins.sortieId).get()).data());
  if (!sortie) return null;
  return {
    dejaRepondu: Boolean(ins.evaluee),
    sortie: versPublic(ins.sortieId, sortie),
    obligatoires: NOTES_OBLIGATOIRES,
    facultatives: QUESTIONS_FACULTATIVES.filter((q) => sortie.questionsFacultatives.includes(q.id)),
  };
}

export type ReponseEvaluation = {
  notes: Record<string, number>;
  recommandation: number;
  plusApprecie: string;
  aAmeliorer: string;
  facultatif: Record<string, string | number | string[]>;
};

/** Enregistre la réponse (une seule par inscription). */
export async function enregistrerEvaluation(jeton: string, r: ReponseEvaluation) {
  const doc = await trouverParJeton(jeton);
  if (!doc) throw new ErreurEvaluation('Lien de questionnaire invalide.');
  const ins = doc.data() as Inscription;
  const sortie = normaliserSortie((await col('sorties').doc(ins.sortieId).get()).data());
  if (!sortie) throw new ErreurEvaluation('Sortie introuvable.');

  // On ne garde que les questions facultatives retenues pour cette sortie, avec des valeurs valides
  const facultatif: Record<string, string | number | string[]> = {};
  let qualitePrix: number | undefined;
  for (const q of QUESTIONS_FACULTATIVES) {
    if (!sortie.questionsFacultatives.includes(q.id)) continue;
    const v = r.facultatif[q.id];
    if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) continue;
    if (q.type === 'etoiles' && typeof v === 'number' && v >= 1 && v <= 5) qualitePrix = Math.round(v);
    else if (q.type === 'choix' && typeof v === 'string' && v in q.choix) facultatif[q.id] = v;
    else if (q.type === 'multiple' && Array.isArray(v)) facultatif[q.id] = v.filter((x) => x in q.choix).slice(0, 10);
    else if (q.type === 'texte' && typeof v === 'string') facultatif[q.id] = v.slice(0, 2000);
  }

  const e: Evaluation = {
    sortieId: ins.sortieId,
    notes: {
      globale: r.notes.globale,
      conformiteAnnonce: r.notes.conformiteAnnonce,
      organisation: r.notes.organisation,
      ambiance: r.notes.ambiance,
      accueil: r.notes.accueil,
      ...(qualitePrix ? { qualitePrix } : {}),
    },
    recommandation: r.recommandation,
    plusApprecie: r.plusApprecie,
    aAmeliorer: r.aAmeliorer,
    facultatif,
    creeLe: Timestamp.now(),
  };
  try {
    await db().runTransaction(async (tx) => {
      tx.create(col('evaluations').doc(doc.id), e); // échoue si une réponse existe déjà
      tx.update(doc.ref, { evaluee: true });
    });
  } catch {
    throw new ErreurEvaluation('Vous avez déjà répondu à ce questionnaire. Merci !');
  }
}

const moyenne = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null);

/** Notes publiques : moyenne de la note globale et nombre d'avis, par sortie passée. */
export async function notesPubliques() {
  const snap = await col('evaluations').orderBy('creeLe', 'desc').limit(3000).get();
  const parSortie = new Map<string, number[]>();
  for (const d of snap.docs) {
    const e = d.data() as Evaluation;
    if (e.ecartee) continue; // avis écarté par un organisateur
    if (!parSortie.has(e.sortieId)) parSortie.set(e.sortieId, []);
    parSortie.get(e.sortieId)!.push(e.notes.globale);
  }
  const ids = [...parSortie.keys()];
  const docs = ids.length ? await db().getAll(...ids.slice(0, 100).map((i) => col('sorties').doc(i))) : [];
  const sorties = docs
    .map((d) => {
      const s = normaliserSortie(d.data());
      const notes = parSortie.get(d.id) ?? [];
      return s
        ? { id: d.id, titre: s.titre, debut: s.debut.toDate().toISOString(), moyenne: moyenne(notes), nombre: notes.length }
        : null;
    })
    .filter((x) => x !== null)
    .sort((a, b) => b.debut.localeCompare(a.debut));
  const toutes = [...parSortie.values()].flat();
  return { moyenne: moyenne(toutes), nombre: toutes.length, sorties: sorties.slice(0, 12) };
}

/** Statistiques détaillées pour les organisateurs (avec les commentaires privés). */
export async function statistiques(sortieId: string | null) {
  const requete = sortieId ? col('evaluations').where('sortieId', '==', sortieId) : col('evaluations').orderBy('creeLe', 'desc').limit(3000);
  const snap = await requete.get();
  const tous = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Evaluation) }));
  // Les avis écartés restent visibles dans les commentaires, mais ne comptent plus dans les notes
  const evals = tous.filter((e) => !e.ecartee);

  const notes: Record<string, number | null> = {};
  for (const q of [...NOTES_OBLIGATOIRES.map((n) => n.id), 'qualitePrix']) {
    notes[q] = moyenne(evals.map((e) => (e.notes as Record<string, number | undefined>)[q]).filter((x): x is number => typeof x === 'number'));
  }
  const repartitionEtoiles = [1, 2, 3, 4, 5].map((n) => evals.filter((e) => e.notes.globale === n).length);
  const recos = evals.map((e) => e.recommandation);
  const promoteurs = recos.filter((x) => x >= 9).length;
  const detracteurs = recos.filter((x) => x <= 6).length;

  const choix: Record<string, Record<string, number>> = {};
  for (const q of QUESTIONS_FACULTATIVES) {
    if (q.type !== 'choix' && q.type !== 'multiple') continue;
    const compte: Record<string, number> = Object.fromEntries(Object.keys(q.choix).map((k) => [k, 0]));
    for (const e of evals) {
      const v = e.facultatif?.[q.id];
      for (const x of Array.isArray(v) ? v : v ? [v] : []) if (String(x) in compte) compte[String(x)]++;
    }
    choix[q.id] = compte;
  }

  // Taux de présence (sur les inscriptions pointées)
  let presence: { presents: number; pointes: number; taux: number | null } | null = null;
  if (sortieId) {
    const ins = await col('inscriptions').where('sortieId', '==', sortieId).where('statut', '==', 'confirmee').get();
    const pointes = ins.docs.filter((d) => (d.data() as Inscription).presence);
    const presents = pointes.filter((d) => (d.data() as Inscription).presence === 'present').length;
    presence = { presents, pointes: pointes.length, taux: pointes.length ? Math.round((presents / pointes.length) * 100) : null };
  }

  // Évolution dans le temps : moyenne par sortie
  const parSortie = new Map<string, number[]>();
  for (const e of evals) {
    if (!parSortie.has(e.sortieId)) parSortie.set(e.sortieId, []);
    parSortie.get(e.sortieId)!.push(e.notes.globale);
  }
  const ids = [...parSortie.keys()].slice(0, 100);
  const docs = ids.length ? await db().getAll(...ids.map((i) => col('sorties').doc(i))) : [];
  const evolution = docs
    .map((d) => {
      const s = normaliserSortie(d.data());
      return s ? { id: d.id, titre: s.titre, debut: s.debut.toDate().toISOString(), moyenne: moyenne(parSortie.get(d.id) ?? []), nombre: parSortie.get(d.id)?.length ?? 0 } : null;
    })
    .filter((x) => x !== null)
    .sort((a, b) => a.debut.localeCompare(b.debut));

  return {
    nombre: evals.length,
    notes,
    repartitionEtoiles,
    recommandation: {
      moyenne: moyenne(recos),
      nps: recos.length ? Math.round(((promoteurs - detracteurs) / recos.length) * 100) : null,
    },
    choix,
    libelles: { obligatoires: NOTES_OBLIGATOIRES, facultatives: QUESTIONS_FACULTATIVES },
    presence,
    evolution,
    // Textes PRIVÉS : jamais renvoyés par une route publique
    ecartes: tous.length - evals.length,
    commentaires: tous
      .map((e) => ({
        id: e.id,
        ecartee: e.ecartee ? { le: e.ecartee.le.toDate().toISOString(), motif: e.ecartee.motif } : null,
        sortieId: e.sortieId,
        date: e.creeLe.toDate().toISOString(),
        note: e.notes.globale,
        plusApprecie: e.plusApprecie,
        aAmeliorer: e.aAmeliorer,
        souhaits: typeof e.facultatif?.souhaits === 'string' ? e.facultatif.souhaits : '',
        remarques: typeof e.facultatif?.remarques === 'string' ? e.facultatif.remarques : '',
      }))
      .sort((a, b) => b.date.localeCompare(a.date)),
  };
}

/** Note moyenne (note globale) et nombre d'avis pour une liste de sorties. */
export async function notesParSortie(ids: string[]): Promise<Record<string, { moyenne: number | null; nombre: number }>> {
  const r: Record<string, { moyenne: number | null; nombre: number }> = {};
  for (let i = 0; i < ids.length; i += 30) {
    const lot = ids.slice(i, i + 30);
    const snap = await col('evaluations').where('sortieId', 'in', lot).get();
    const notes = new Map<string, number[]>();
    for (const d of snap.docs) {
      const e = d.data() as Evaluation;
      if (e.ecartee) continue;
      if (!notes.has(e.sortieId)) notes.set(e.sortieId, []);
      notes.get(e.sortieId)!.push(e.notes.globale);
    }
    for (const id of lot) {
      const n = notes.get(id) ?? [];
      r[id] = { moyenne: moyenne(n), nombre: n.length };
    }
  }
  return r;
}

/* ------------------------------------------------------------------ */
/* Modération des avis                                                  */
/* Écarter : l'avis ne compte plus dans les notes publiques (réversible). */
/* Supprimer : effacé définitivement (administrateurs). La personne ne  */
/* peut pas répondre une deuxième fois au questionnaire.               */
/* ------------------------------------------------------------------ */
export async function ecarterAvis(id: string, motif: string, uid: string) {
  const ref = col('evaluations').doc(id);
  if (!(await ref.get()).exists) throw new ErreurEvaluation('Avis introuvable.');
  await ref.update({ ecartee: { le: Timestamp.now(), par: uid, motif } });
  await journaliser(uid, 'avis_ecarte', `evaluations/${id}`, { motif });
}

export async function retablirAvis(id: string, uid: string) {
  const ref = col('evaluations').doc(id);
  if (!(await ref.get()).exists) throw new ErreurEvaluation('Avis introuvable.');
  await ref.update({ ecartee: null });
  await journaliser(uid, 'avis_retabli', `evaluations/${id}`, {});
}

export async function supprimerAvis(id: string, motif: string, uid: string) {
  const ref = col('evaluations').doc(id);
  const d = await ref.get();
  if (!d.exists) throw new ErreurEvaluation('Avis introuvable.');
  const e = d.data() as Evaluation;
  await ref.delete();
  await journaliser(uid, 'avis_supprime', `evaluations/${id}`, { motif, sortieId: e.sortieId, note: e.notes?.globale ?? null });
}
