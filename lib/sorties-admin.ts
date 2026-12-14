import 'server-only';
import { randomBytes } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { promouvoir } from './annulation';
import { versSaisieParis } from './dates';
import { db } from './firebase-admin';
import { journaliser } from './journal';
import { COLLECTIONS, type Inscription, type Participant, type Sortie } from './modele';
import { lireParametres } from './parametres';
import { normaliserSortie } from './sorties';

/** Gestion des sorties par les organisateurs. */

export class ErreurSortie extends Error {}

export type SaisieSortie = {
  titre: string;
  categorie: string;
  description: string;
  lieu: string;
  debut: Date;
  photoUrl: string | null;
  consignes: string;
  prix: string | null;
  places: number;
  attenteMax: number;
  publiee: boolean;
  questionsFacultatives: string[];
};

const col = (nom: keyof typeof COLLECTIONS) => db().collection(COLLECTIONS[nom]);

function slug(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50);
}

function versAdmin(id: string, s: Sortie) {
  return {
    id,
    titre: s.titre,
    categorie: s.categorie,
    description: s.description,
    lieu: s.lieu,
    debut: s.debut.toDate().toISOString(),
    debutSaisie: versSaisieParis(s.debut.toDate()),
    photoUrl: s.photoUrl,
    consignes: s.consignes,
    prix: s.prix,
    places: s.places,
    attenteMax: s.attenteMax,
    publiee: s.publiee,
    nbConfirmes: s.nbConfirmes,
    nbAttente: s.nbAttente,
    questionsFacultatives: s.questionsFacultatives,
  };
}

export async function listerSortiesAdmin() {
  const snap = await col('sorties').orderBy('debut', 'desc').limit(300).get();
  return snap.docs
    .map((d) => {
      const s = normaliserSortie(d.data());
      return s ? versAdmin(d.id, s) : null;
    })
    .filter((x) => x !== null);
}

export async function lireSortieAdmin(id: string) {
  const s = normaliserSortie((await col('sorties').doc(id).get()).data());
  return s ? versAdmin(id, s) : null;
}

export async function creerSortie(d: SaisieSortie, uid: string): Promise<string> {
  const jour = d.debut.toISOString().slice(0, 10).replace(/-/g, '');
  const id = `${slug(d.titre) || 'sortie'}-${jour}-${randomBytes(2).toString('hex')}`;
  const ts = Timestamp.now();
  await col('sorties').doc(id).create({
    ...d,
    debut: Timestamp.fromDate(d.debut),
    nbConfirmes: 0,
    nbAttente: 0,
    dernierRangAttente: 0,
    creeLe: ts,
    modifieLe: ts,
  });
  await journaliser(uid, 'creation_sortie', `sorties/${id}`, { titre: d.titre });
  return id;
}

export async function modifierSortie(id: string, d: Partial<SaisieSortie>, uid: string) {
  const ref = col('sorties').doc(id);
  const avant = normaliserSortie((await ref.get()).data());
  if (!avant) throw new ErreurSortie('Sortie introuvable.');
  const maj: Record<string, unknown> = { ...d, modifieLe: Timestamp.now() };
  if (d.debut) maj.debut = Timestamp.fromDate(d.debut);
  await ref.update(maj);
  await journaliser(uid, 'modification_sortie', `sorties/${id}`, { champs: Object.keys(d) });

  // Plus de places qu'avant : la liste d'attente avance automatiquement
  const p = await lireParametres();
  if (d.places !== undefined && d.places > avant.places && p.modePromotionTardive !== 'manuel') {
    await promouvoir(id).catch((e) => console.error('[promotion après modification]', e));
  }
  const apres = await lireSortieAdmin(id);
  const avertissement =
    apres && apres.nbConfirmes > apres.places
      ? `Attention : ${apres.nbConfirmes} personnes sont déjà inscrites pour ${apres.places} places. Personne n'est désinscrit automatiquement.`
      : null;
  return { sortie: apres, avertissement };
}

export async function supprimerSortie(id: string, uid: string) {
  const toutes = await col('inscriptions').where('sortieId', '==', id).get();
  if (toutes.docs.some((d) => (d.data() as Inscription).statut !== 'annulee')) {
    throw new ErreurSortie(
      'Des personnes sont inscrites à cette sortie. Dépubliez-la, ou annulez d\'abord les inscriptions (les participants seront prévenus par e-mail).',
    );
  }
  await col('sorties').doc(id).delete();
  await journaliser(uid, 'suppression_sortie', `sorties/${id}`);
}

/** Inscrits d'une sortie : confirmés, puis liste d'attente, puis annulations. */
export async function inscritsDeSortie(sortieId: string) {
  const snap = await col('inscriptions').where('sortieId', '==', sortieId).get();
  const ids = [...new Set(snap.docs.map((d) => (d.data() as Inscription).participantId).filter((x) => x !== 'efface'))];
  const parts = new Map<string, Participant>();
  if (ids.length) {
    for (let i = 0; i < ids.length; i += 100) {
      const docs = await db().getAll(...ids.slice(i, i + 100).map((x) => col('participants').doc(x)));
      for (const d of docs) if (d.exists) parts.set(d.id, d.data() as Participant);
    }
  }
  const ordre = { confirmee: 0, attente: 1, annulee: 2 } as const;
  const iso = (t: Timestamp | null | undefined) => t?.toDate().toISOString() ?? null;
  return snap.docs
    .map((d) => {
      const i = d.data() as Inscription;
      const p = parts.get(i.participantId);
      return {
        id: d.id,
        participantId: i.participantId,
        prenom: p?.prenom ?? '(effacé)',
        nom: p?.nom ?? '',
        email: p?.email ?? '',
        telephone: p?.telephone ?? '',
        absences: p?.absencesNonPrevenues ?? 0,
        listeRouge: Boolean(p?.listeRouge),
        suspendu: Boolean(p?.suspenduJusquau && p.suspenduJusquau.toMillis() > Date.now()),
        statut: i.statut,
        rangAttente: i.rangAttente,
        presence: i.presence,
        inscritLe: iso(i.creeLe),
        engagementAccepteLe: iso(i.acceptation?.accepteLe),
        annuleeLe: iso(i.annuleeLe),
        annuleePar: i.annuleePar,
        promueLe: iso(i.promueLe),
        evaluee: Boolean(i.evaluee),
      };
    })
    .sort(
      (a, b) =>
        ordre[a.statut] - ordre[b.statut] ||
        (a.rangAttente ?? 0) - (b.rangAttente ?? 0) ||
        (a.inscritLe ?? '').localeCompare(b.inscritLe ?? ''),
    );
}

/** Export CSV (ouvrable dans Excel) des inscrits d'une sortie. */
export async function exportCsv(
  sortieId: string,
  uid: string,
  avecTelephone = false,
): Promise<{ nom: string; contenu: string }> {
  const s = await lireSortieAdmin(sortieId);
  if (!s) throw new ErreurSortie('Sortie introuvable.');
  const lignes = await inscritsDeSortie(sortieId);
  const statut = { confirmee: 'Confirmée', attente: "Liste d'attente", annulee: 'Annulée' } as const;
  const presence = { present: 'Présent', absent_prevenu: 'Absent prévenu', absent_non_prevenu: 'Absent non prévenu' } as const;
  const fr = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' }) : '';
  const cellule = (v: unknown) => {
    const t = String(v ?? '');
    // protection contre l'injection de formules dans Excel
    const sur = /^[=+\-@\t\r]/.test(t) ? `'${t}` : t;
    return `"${sur.replace(/"/g, '""')}"`;
  };
  const entete = ['Statut', 'Rang attente', 'Prénom', 'Nom', 'E-mail', ...(avecTelephone ? ['Téléphone'] : []), 'Inscrit le', 'Engagement accepté le', 'Présence', 'Absences non prévenues (total)', 'Liste rouge'];
  const corps = lignes.map((l) =>
    [
      statut[l.statut],
      l.rangAttente ?? '',
      l.prenom,
      l.nom,
      l.email,
      ...(avecTelephone ? [l.telephone] : []),
      fr(l.inscritLe),
      fr(l.engagementAccepteLe),
      l.presence ? presence[l.presence] : '',
      l.absences,
      l.listeRouge ? 'Oui' : '',
    ]
      .map(cellule)
      .join(';'),
  );
  await journaliser(uid, 'export_inscrits', `sorties/${sortieId}`, { lignes: lignes.length });
  return {
    nom: `inscrits-${sortieId}.csv`,
    contenu: '﻿' + [entete.map(cellule).join(';'), ...corps].join('\r\n'),
  };
}

/** Vue d'ensemble du tableau de bord. */
export async function vueEnsemble() {
  const p = await lireParametres();
  const maintenant = Timestamp.now();
  const [prochaines, alertes, echecs, idees] = await Promise.all([
    col('sorties').where('debut', '>=', maintenant).orderBy('debut').limit(10).get(),
    col('participants').where('absencesNonPrevenues', '>=', p.seuilAlerteAbsences).get(),
    col('envois').where('statut', '==', 'echec').get(),
    col('idees').where('etat', '==', 'nouvelle').get(),
  ]);
  const depuis7j = Date.now() - 7 * 86_400_000;
  return {
    prochaines: prochaines.docs
      .map((d) => {
        const s = normaliserSortie(d.data());
        return s ? versAdmin(d.id, s) : null;
      })
      .filter((x) => x !== null),
    alertes: alertes.docs.map((d) => {
      const x = d.data() as Participant;
      return {
        id: d.id,
        prenom: x.prenom,
        nom: x.nom,
        absences: x.absencesNonPrevenues,
        listeRouge: Boolean(x.listeRouge),
      };
    }),
    envoisEnEchec: echecs.docs.filter((d) => (d.data().creeLe as Timestamp)?.toMillis() > depuis7j).length,
    ideesNouvelles: idees.size,
    seuils: { alerte: p.seuilAlerteAbsences, listeRouge: p.seuilListeRouge },
  };
}
