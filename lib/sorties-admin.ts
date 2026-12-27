import 'server-only';
import { randomBytes } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { promouvoir } from './annulation';
import { versSaisieParis } from './dates';
import { db } from './firebase-admin';
import { journaliser } from './journal';
import { COLLECTIONS, type Inscription, type Participant, type Sortie } from './modele';
import { lireParametres } from './parametres';
import { normaliserSortie, MAX_ALBUM } from './sorties';
import { supprimerPhotos } from './photos';
import { effacerDiscussionSortie, messagesNonLus } from './discussions';
import { envoyerEmail, h, mise_en_page } from './email';
import { MODELES_DEFAUT } from './messages';
import { recalculerAbsences } from './suivi';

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
    album: s.album,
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

/** Album photo d'une sortie : remplace la liste (ordre compris). Les photos retirées sont effacées. */
export async function modifierAlbum(id: string, album: string[], uid: string): Promise<string[]> {
  const ref = col('sorties').doc(id);
  const avant = normaliserSortie((await ref.get()).data());
  if (!avant) throw new ErreurSortie('Sortie introuvable.');
  const nouveau = [...new Set(album)].slice(0, MAX_ALBUM);
  await ref.update({ album: nouveau, modifieLe: Timestamp.now() });
  const retirees = avant.album.filter((u) => !nouveau.includes(u) && u !== avant.photoUrl);
  if (retirees.length) await supprimerPhotos(retirees).catch((e) => console.error('[album, nettoyage]', e));
  await journaliser(uid, 'modification_album', `sorties/${id}`, { photos: nouveau.length });
  return nouveau;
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

/**
 * Suppression d'une sortie.
 * - Sans inscrit actif : suppression simple.
 * - Avec des inscrits : réservée aux administrateurs, avec « force ». Les inscrits peuvent
 *   être prévenus par e-mail (sortie à venir uniquement). Tout ce qui dépend de la sortie est
 *   effacé (inscriptions, évaluations, commentaires internes, traces d'envoi) et les compteurs
 *   d'absences des participants concernés sont recalculés.
 */
export async function supprimerSortie(
  id: string,
  uid: string,
  opts: { force?: boolean; prevenir?: boolean; estAdmin?: boolean } = {},
): Promise<{ inscriptionsSupprimees: number; prevenus: number; echecs: number }> {
  const ref = col('sorties').doc(id);
  const sortie = normaliserSortie((await ref.get()).data());
  if (!sortie) throw new ErreurSortie('Sortie introuvable.');

  const insSnap = await col('inscriptions').where('sortieId', '==', id).get();
  const actives = insSnap.docs.filter((d) => (d.data() as Inscription).statut !== 'annulee');
  if (actives.length && !opts.force) {
    throw new ErreurSortie(
      `${actives.length} personne(s) sont inscrites à cette sortie. Confirmez la suppression définitive pour continuer.`,
    );
  }
  if (actives.length && !opts.estAdmin) {
    throw new ErreurSortie(
      "Cette sortie a des inscrits : seul un administrateur peut la supprimer. Vous pouvez la dépublier en attendant.",
    );
  }

  // 1. Prévenir les inscrits (seulement si la sortie n'a pas encore eu lieu)
  let prevenus = 0;
  let echecs = 0;
  const aVenir = sortie.debut.toDate().getTime() > Date.now();
  if (opts.prevenir && aVenir && actives.length) {
    const quand = sortie.debut.toDate().toLocaleString('fr-FR', {
      timeZone: 'Europe/Paris',
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      hour: '2-digit',
      minute: '2-digit',
    });
    for (const d of actives) {
      const ins = d.data() as Inscription;
      const part = (await col('participants').doc(ins.participantId).get()).data() as Participant | undefined;
      if (!part?.email) continue;
      const corps = `<p>Bonjour ${h(part.prenom || '')},</p>
<p>Nous sommes désolés : la sortie <strong>« ${h(sortie.titre)} »</strong> prévue le ${h(quand)} est <strong>annulée</strong>. Votre inscription est donc annulée elle aussi, vous n'avez rien à faire.</p>
<p>Si vous aviez réglé une participation, nous reviendrons vers vous pour le remboursement.</p>
<p>Retrouvez nos prochaines sorties sur <a href="${h(process.env.SITE_URL || 'https://www.asso-ana.fr')}">notre site</a>.</p>
<p>À très bientôt,<br>L'équipe de l'ANA</p>`;
      try {
        await envoyerEmail({
          a: part.email,
          nom: `${part.prenom || ''} ${part.nom || ''}`.trim(),
          sujet: `Sortie annulée : ${sortie.titre}`,
          html: mise_en_page('Sortie annulée', corps),
          texte: `Bonjour ${part.prenom || ''},\n\nLa sortie « ${sortie.titre} » prévue le ${quand} est annulée. Votre inscription est donc annulée elle aussi.\n\nL'équipe de l'ANA`,
        });
        prevenus++;
      } catch (e) {
        echecs++;
        console.error('[suppression sortie, e-mail]', e instanceof Error ? e.message : e);
      }
    }
  }

  // 2. Effacer tout ce qui dépend de la sortie
  const [evalSnap, comSnap, ideeSnap] = await Promise.all([
    col('evaluations').where('sortieId', '==', id).get(),
    col('commentairesInternes').where('sortieId', '==', id).get(),
    col('idees').where('sortieId', '==', id).get(),
  ]);
  const aEffacer = [...insSnap.docs.map((d) => d.ref), ...evalSnap.docs.map((d) => d.ref), ...comSnap.docs.map((d) => d.ref)];
  for (const d of insSnap.docs) for (const m of MODELES_DEFAUT) aEffacer.push(col('envois').doc(`${m.cle}:${d.id}`));
  for (let i = 0; i < aEffacer.length; i += 400) {
    const lot = db().batch();
    aEffacer.slice(i, i + 400).forEach((r) => lot.delete(r));
    await lot.commit();
  }
  if (ideeSnap.size) {
    const lot = db().batch();
    ideeSnap.docs.forEach((d) => lot.update(d.ref, { sortieId: null }));
    await lot.commit();
  }
  await ref.delete();
  await effacerDiscussionSortie(id).catch((e) => console.error('[suppression sortie, discussion]', e));
  await supprimerPhotos([...sortie.album, ...(sortie.photoUrl ? [sortie.photoUrl] : [])]).catch((e) =>
    console.error('[suppression sortie, photos]', e),
  );

  // 3. Recalculer les absences (une absence pointée sur cette sortie ne compte plus)
  const concernes = new Set<string>(
    insSnap.docs.filter((d) => (d.data() as Inscription).presence === 'absent_non_prevenu').map((d) => (d.data() as Inscription).participantId),
  );
  for (const p of concernes) await recalculerAbsences(p).catch((e) => console.error('[recalcul absences]', e));

  await journaliser(uid, 'suppression_sortie', `sorties/${id}`, {
    titre: sortie.titre,
    inscriptionsSupprimees: insSnap.size,
    prevenus,
  });
  return { inscriptionsSupprimees: insSnap.size, prevenus, echecs };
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
    messagesNonLus: await messagesNonLus(),
    seuils: { alerte: p.seuilAlerteAbsences, listeRouge: p.seuilListeRouge },
  };
}

/**
 * « Écrire aux inscrits » : un e-mail envoyé à toutes les personnes inscrites à une sortie
 * (changement d'heure, de lieu, information pratique…). {prenom} est remplacé par le prénom.
 */
export async function ecrireAuxInscrits(
  id: string,
  d: { objet: string; texte: string; destinataires: 'confirmes' | 'tous' },
  uid: string,
): Promise<{ envoyes: number; echecs: number; sansEmail: number }> {
  const sSnap = await col('sorties').doc(id).get();
  if (!sSnap.exists) throw new ErreurSortie('Sortie introuvable.');
  const sortie = sSnap.data() as Sortie;
  const insSnap = await col('inscriptions').where('sortieId', '==', id).get();
  const cibles = insSnap.docs
    .map((x) => x.data() as Inscription)
    .filter((i) => (d.destinataires === 'tous' ? i.statut !== 'annulee' : i.statut === 'confirmee'));
  if (!cibles.length) throw new ErreurSortie('Personne à prévenir : aucune inscription pour cette sortie.');
  const site = process.env.SITE_URL || 'https://www.asso-ana.fr';
  let envoyes = 0;
  let echecs = 0;
  let sansEmail = 0;
  const dejaVus = new Set<string>();
  for (const ins of cibles) {
    if (dejaVus.has(ins.participantId)) continue;
    dejaVus.add(ins.participantId);
    const part = (await col('participants').doc(ins.participantId).get()).data() as Participant | undefined;
    if (!part?.email) {
      sansEmail++;
      continue;
    }
    const texte = d.texte.replace(/\{prenom\}/g, part.prenom || '');
    const paragraphes = texte
      .split(/\n{2,}/)
      .map((p) => `<p>${h(p).replace(/\n/g, '<br>')}</p>`)
      .join('\n');
    const corps = `${paragraphes}
<p style="color:#666;font-size:14px">Ce message concerne la sortie <strong>« ${h(sortie.titre)} »</strong>. <a href="${h(site)}/sortie?id=${encodeURIComponent(id)}">Voir la sortie</a></p>`;
    try {
      await envoyerEmail({
        a: part.email,
        nom: `${part.prenom || ''} ${part.nom || ''}`.trim(),
        sujet: d.objet,
        html: mise_en_page(d.objet, corps),
        texte: `${texte}\n\nCe message concerne la sortie « ${sortie.titre} » : ${site}/sortie?id=${encodeURIComponent(id)}`,
      });
      envoyes++;
    } catch (e) {
      echecs++;
      console.error('[écrire aux inscrits]', e instanceof Error ? e.message : e);
    }
  }
  await journaliser(uid, 'message_inscrits', `sorties/${id}`, { objet: d.objet, destinataires: d.destinataires, envoyes, echecs });
  return { envoyes, echecs, sansEmail };
}
