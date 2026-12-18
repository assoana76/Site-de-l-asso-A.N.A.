import 'server-only';

import { Timestamp, type DocumentReference } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { envoyerEmail, h, mise_en_page, fournisseurEmail } from './email';
import { texteParis } from './dates';
import { COLLECTIONS, type Organisateur } from './modele';

export type TypeReunion = 'assemblee_generale' | 'preparation_sorties' | 'reunion_bureau' | 'autre';

type ReunionDoc = {
  titre: string;
  type: TypeReunion;
  debut: Timestamp;
  fin: Timestamp | null;
  lieu: string;
  visio: string;
  ordreDuJour: string[];
  compteRendu: string;
  decisions: { texte: string; responsable: string; echeance: string }[];
  creePar: string;
  creeLe: Timestamp;
  modifieLe: Timestamp;
  archivee: boolean;
};

const col = () => db().collection(COLLECTIONS.reunions);
const colInvites = () => db().collection(COLLECTIONS.reunionsInvites);
const inviteId = (reunionId: string, uid: string) => `${reunionId}__${uid}`;
const nomType: Record<TypeReunion, string> = {
  assemblee_generale: 'Assemblée générale',
  preparation_sorties: 'Préparation des sorties',
  reunion_bureau: 'Réunion de bureau',
  autre: 'Autre',
};

function details(d: ReunionDoc, id: string) {
  return {
    id, titre: d.titre, type: d.type, typeLibelle: nomType[d.type] ?? 'Autre',
    debut: d.debut.toDate().toISOString(), fin: d.fin?.toDate().toISOString() ?? null,
    lieu: d.lieu, visio: d.visio, ordreDuJour: d.ordreDuJour ?? [],
    compteRendu: d.compteRendu ?? '', decisions: d.decisions ?? [],
    archivee: Boolean(d.archivee),
  };
}

async function actifs() {
  const snap = await db().collection(COLLECTIONS.organisateurs).where('actif', '==', true).get();
  return snap.docs
    .filter((d) => !d.data().supprime && ['admin', 'organisateur', 'membre'].includes(String(d.data().role)))
    .map((d) => ({ uid: d.id, ...(d.data() as Organisateur) }))
    .filter((o) => Boolean(o.email));
}

function contenuMail(r: ReunionDoc, rappel = false) {
  const date = texteParis(r.debut.toDate());
  const lieu = r.lieu || (r.visio ? 'En visioconférence' : 'À préciser');
  const sujets = (r.ordreDuJour ?? []).map((s) => `<li>${h(s)}</li>`).join('');
  const baseSite = process.env.SITE_URL || 'https://www.asso-ana.fr';
  const urlEspace = `${baseSite.endsWith('/') ? baseSite.slice(0, -1) : baseSite}/organisateurs#reunions`;
  const lien = r.visio ? `<p><strong>Visioconférence :</strong> <a href="${h(r.visio)}">${h(r.visio)}</a></p>` : '';
  return {
    sujet: `${rappel ? 'Rappel – ' : 'Convocation – '}${r.titre}`,
    html: mise_en_page(rappel ? 'Rappel de réunion' : 'Convocation à une réunion', `
      <p>Bonjour,</p><p>${rappel ? 'Nous vous rappelons la réunion prévue prochainement :' : 'Vous êtes convié(e) à la réunion suivante :'}</p>
      <p><strong>${h(r.titre)}</strong><br>${h(nomType[r.type] ?? 'Autre')}<br>${h(date)}</p>
      <p><strong>Lieu :</strong> ${h(lieu)}</p>${lien}
      ${sujets ? `<p><strong>Ordre du jour :</strong></p><ol>${sujets}</ol>` : ''}
      <p>Merci d'indiquer votre présence ou votre absence dans l'espace organisateurs de l'ANA.</p><p><a href="${h(urlEspace)}">Accéder aux réunions de l'ANA</a></p>`),
    texte: `Bonjour,\n\n${rappel ? 'Rappel de la réunion' : 'Vous êtes convié(e) à la réunion'} : ${r.titre}\n${date}\nLieu : ${lieu}\n${r.visio ? 'Visioconférence : ' + r.visio + '\n' : ''}\nOrdre du jour :\n${(r.ordreDuJour ?? []).map((s, i) => `${i + 1}. ${s}`).join('\n')}\n\nAccès à l'espace organisateurs : ${urlEspace}\n\nMerci de répondre à l'invitation.`,
  };
}

async function envoyerUneFois(inviteRef: DocumentReference, r: ReunionDoc, rappel: boolean): Promise<boolean> {
  const champ = rappel ? 'rappelStatut' : 'convocationStatut';
  const dateChamp = rappel ? 'rappelEnvoyeLe' : 'convocationEnvoyeeLe';
  const claim = await db().runTransaction(async (tx) => {
    const snap = await tx.get(inviteRef);
    if (!snap.exists) return null;
    const data = snap.data()!;
    if (data[champ] === 'envoye' || data[champ] === 'en_cours') return null;
    tx.update(inviteRef, { [champ]: 'en_cours', [champ + 'Erreur']: null });
    return { email: String(data.email ?? ''), nom: String(data.prenom ?? '') };
  });
  if (!claim?.email || !fournisseurEmail()) {
    if (claim) await inviteRef.update({ [champ]: 'echec', [champ + 'Erreur']: 'Service e-mail non configuré' });
    return false;
  }
  try {
    const mail = contenuMail(r, rappel);
    await envoyerEmail({ a: claim.email, nom: claim.nom, sujet: mail.sujet, html: mail.html, texte: mail.texte });
    await inviteRef.update({ [champ]: 'envoye', [dateChamp]: Timestamp.now(), [champ + 'Erreur']: null });
    return true;
  } catch (e) {
    await inviteRef.update({ [champ]: 'echec', [champ + 'Erreur']: (e instanceof Error ? e.message : String(e)).slice(0, 400) });
    return false;
  }
}

export async function creerReunion(d: {
  titre: string; type: TypeReunion; debut: Date; fin: Date | null; lieu: string; visio: string; ordreDuJour: string[];
}, uid: string) {
  const ref = col().doc();
  const r: ReunionDoc = {
    titre: d.titre, type: d.type, debut: Timestamp.fromDate(d.debut),
    fin: d.fin ? Timestamp.fromDate(d.fin) : null, lieu: d.lieu, visio: d.visio,
    ordreDuJour: d.ordreDuJour, compteRendu: '', decisions: [], creePar: uid,
    creeLe: Timestamp.now(), modifieLe: Timestamp.now(), archivee: false,
  };
  await ref.set(r);
  const invitations = await envoyerConvocations(ref.id);
  return { id: ref.id, ...invitations };
}

export async function envoyerConvocations(id: string) {
  const ref = col().doc(id);
  const snap = await ref.get();
  if (!snap.exists) throw new Error('Réunion introuvable.');
  const r = snap.data() as ReunionDoc;
  const comptes = await actifs();
  let envoyees = 0;
  let echecs = 0;
  for (const o of comptes) {
    const inviteRef = colInvites().doc(inviteId(id, o.uid));
    await inviteRef.set({
      reunionId: id, uid: o.uid, prenom: o.prenom, email: o.email, role: o.role,
      reponse: 'en_attente', convocationStatut: 'a_envoyer',
      rappelStatut: 'a_envoyer', creeLe: Timestamp.now(),
    }, { merge: true });
    if (await envoyerUneFois(inviteRef, r, false)) envoyees++;
    else echecs++;
  }
  return { invites: comptes.length, envoyees, echecs };
}

export async function listerReunions(uid: string) {
  const snap = await col().where('archivee', '==', false).get();
  const reunions = await Promise.all(snap.docs.map(async (d) => {
    const r = d.data() as ReunionDoc;
    const invites = await colInvites().where('reunionId', '==', d.id).get();
    const moi = invites.docs.find((x) => x.data().uid === uid)?.data();
    const reponses = { present: 0, absent: 0, en_attente: 0 };
    for (const x of invites.docs) {
      const k = x.data().reponse as keyof typeof reponses;
      if (k in reponses) reponses[k]++;
    }
    if (!moi) return null;
    return { ...details(r, d.id), maReponse: moi.reponse ?? 'en_attente', reponses, nbInvites: invites.size };
  }));
  return reunions.filter((r) => r !== null).sort((a, b) => a.debut.localeCompare(b.debut));
}

export async function lireReunion(id: string, uid: string) {
  const ref = col().doc(id);
  const snap = await ref.get();
  if (!snap.exists || snap.data()?.archivee) return null;
  const r = snap.data() as ReunionDoc;
  const invitesSnap = await colInvites().where('reunionId', '==', id).get();
  const invites = invitesSnap.docs.map((d) => {
    const x = d.data();
    return { uid: x.uid, prenom: x.prenom, role: x.role, reponse: x.reponse, convocationStatut: x.convocationStatut };
  });
  const mine = invitesSnap.docs.find((d) => d.data().uid === uid);
  if (!mine) throw new Error("Vous n'êtes pas invité à cette réunion.");
  return { ...details(r, id), invites, maReponse: mine.data().reponse };
}

export async function repondreReunion(id: string, uid: string, reponse: 'present' | 'absent') {
  const ref = colInvites().doc(inviteId(id, uid));
  const snap = await ref.get();
  if (!snap.exists) throw new Error("Vous n'êtes pas invité à cette réunion.");
  await ref.update({ reponse, reponduLe: Timestamp.now() });
}

export async function modifierReunion(id: string, d: {
  titre?: string; type?: TypeReunion; debut?: Date; fin?: Date | null; lieu?: string; visio?: string;
  ordreDuJour?: string[]; compteRendu?: string;
  decisions?: { texte: string; responsable: string; echeance: string }[];
}) {
  const ref = col().doc(id);
  const snap = await ref.get();
  if (!snap.exists || snap.data()?.archivee) throw new Error('Réunion introuvable.');
  const maj: Record<string, unknown> = { modifieLe: Timestamp.now() };
  for (const k of ['titre', 'type', 'lieu', 'visio', 'ordreDuJour', 'compteRendu', 'decisions'] as const) {
    if (d[k] !== undefined) maj[k] = d[k];
  }
  if (d.debut) maj.debut = Timestamp.fromDate(d.debut);
  if (d.fin !== undefined) maj.fin = d.fin ? Timestamp.fromDate(d.fin) : null;
  await ref.update(maj);
  if (d.debut || d.titre || d.type || d.lieu || d.visio || d.ordreDuJour) {
    const fresh = await ref.get();
    const r = fresh.data() as ReunionDoc;
    const invites = await colInvites().where('reunionId', '==', id).get();
    for (const invite of invites.docs) {
      const compte = await db().collection(COLLECTIONS.organisateurs).doc(String(invite.data().uid)).get();
      if (!compte.exists || compte.data()?.actif !== true || compte.data()?.supprime === true) continue;
      await invite.ref.update({ convocationStatut: 'a_envoyer', convocationEnvoyeeLe: null, rappelStatut: 'a_envoyer', rappelEnvoyeLe: null });
      await envoyerUneFois(invite.ref, r, false);
    }
  }
}

export async function archiverReunion(id: string) {
  await col().doc(id).update({ archivee: true, modifieLe: Timestamp.now() });
}

/** Rappel unique la veille (fenêtre 24 h à 23 h avant le début). */
export async function envoyerRappelsReunions(maintenant = Date.now()) {
  const borneBasse = maintenant + 23 * 60 * 60 * 1000;
  const borneHaute = maintenant + 24 * 60 * 60 * 1000;
  const snap = await col().where('archivee', '==', false).get();
  let rappels = 0;
  for (const d of snap.docs) {
    const r = d.data() as ReunionDoc;
    const debutMs = r.debut.toMillis();
    if (debutMs < borneBasse || debutMs > borneHaute) continue;
    const invites = await colInvites().where('reunionId', '==', d.id).get();
    for (const invite of invites.docs) {
      if (invite.data().reponse === 'absent') continue;
      const compte = await db().collection(COLLECTIONS.organisateurs).doc(String(invite.data().uid)).get();
      if (!compte.exists || compte.data()?.actif !== true || compte.data()?.supprime === true) continue;
      await envoyerUneFois(invite.ref, r, true);
      rappels++;
    }
  }
  return { rappels };
}
