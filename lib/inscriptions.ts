import 'server-only';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { h, mise_en_page } from './email';
import { envoyerEmailUneFois } from './envois';
import {
  COLLECTIONS,
  type Inscription,
  type Parametres,
  type Participant,
  type StatutInscription,
} from './modele';
import { lireParametres } from './parametres';
import { empreinte, jetonPour } from './securite';
import { normaliserSortie, versPublic, type SortiePublique } from './sorties';

export type DonneesInscription = {
  sortieId: string;
  prenom: string;
  nom: string;
  email: string; // déjà en minuscules
  telephone: string; // déjà au format international
  versionModalites: string;
};

/** Erreur prévue, avec un message affichable au participant. */
export class ErreurInscription extends Error {
  constructor(
    public code: 'sortie_introuvable' | 'sortie_passee' | 'complet' | 'deja_inscrit' | 'suspendu' | 'modalites',
    message: string,
  ) {
    super(message);
  }
}

export function lienPersonnel(jeton: string): string {
  const site = (process.env.SITE_URL || 'https://site-asso-ana.vercel.app').replace(/\/$/, '');
  return `${site}/#inscription-${jeton}`;
}

/**
 * Crée une inscription. Tout se passe dans UNE transaction Firestore :
 * si deux personnes demandent la dernière place au même instant, Firestore
 * rejoue la seconde transaction, qui voit alors la sortie complète.
 */
export async function creerInscription(d: DonneesInscription) {
  const parametres = await lireParametres();
  if (d.versionModalites !== parametres.versionModalites) {
    throw new ErreurInscription('modalites', 'Les modalités de participation ont été mises à jour. Rechargez la page, puis réessayez.');
  }

  const base = db();
  const refSortie = base.collection(COLLECTIONS.sorties).doc(d.sortieId);
  const refParticipant = base.collection(COLLECTIONS.participants).doc(d.email);
  const refInscription = base.collection(COLLECTIONS.inscriptions).doc();
  const jeton = jetonPour(refInscription.id);

  const resultat = await base.runTransaction(async (tx) => {
    // 1. Toutes les lectures d'abord (règle des transactions Firestore)
    const [docSortie, docParticipant, existantes] = await Promise.all([
      tx.get(refSortie),
      tx.get(refParticipant),
      tx.get(
        base
          .collection(COLLECTIONS.inscriptions)
          .where('sortieId', '==', d.sortieId)
          .where('participantId', '==', d.email),
      ),
    ]);

    const sortie = normaliserSortie(docSortie.data());
    if (!sortie || !sortie.publiee) {
      throw new ErreurInscription('sortie_introuvable', "Cette sortie n'existe pas ou n'est plus proposée.");
    }
    const maintenant = Timestamp.now();
    if (sortie.debut.toMillis() <= maintenant.toMillis()) {
      throw new ErreurInscription('sortie_passee', 'Cette sortie a déjà commencé : les inscriptions sont fermées.');
    }
    if (existantes.docs.some((doc) => (doc.data() as Inscription).statut !== 'annulee')) {
      throw new ErreurInscription(
        'deja_inscrit',
        'Vous êtes déjà inscrit(e) à cette sortie avec cette adresse e-mail. Retrouvez votre inscription grâce au lien reçu par e-mail.',
      );
    }
    const participant = docParticipant.exists ? (docParticipant.data() as Participant) : null;
    if (participant?.suspenduJusquau && participant.suspenduJusquau.toMillis() > maintenant.toMillis()) {
      throw new ErreurInscription(
        'suspendu',
        "Votre inscription ne peut pas être enregistrée pour le moment. Contactez l'équipe à assoana76@gmail.com.",
      );
    }

    // 2. Place confirmée, liste d'attente, ou complet
    let statut: StatutInscription;
    let rangAttente: number | null = null;
    const majSortie: Record<string, unknown> = { modifieLe: maintenant };
    if (sortie.nbConfirmes < sortie.places) {
      statut = 'confirmee';
      majSortie.nbConfirmes = sortie.nbConfirmes + 1;
    } else if (sortie.nbAttente < sortie.attenteMax) {
      statut = 'attente';
      rangAttente = sortie.dernierRangAttente + 1;
      majSortie.nbAttente = sortie.nbAttente + 1;
      majSortie.dernierRangAttente = rangAttente;
    } else {
      throw new ErreurInscription('complet', "Désolé, la sortie et sa liste d'attente sont complètes.");
    }

    // 3. Écritures
    tx.update(refSortie, majSortie);

    if (participant) {
      // Coordonnées mises à jour avec la dernière saisie ; l'historique est conservé
      tx.update(refParticipant, {
        prenom: d.prenom,
        nom: d.nom,
        telephone: d.telephone,
        derniereActivite: maintenant,
      });
    } else {
      const nouveau: Participant = {
        email: d.email,
        prenom: d.prenom,
        nom: d.nom,
        telephone: d.telephone,
        absencesNonPrevenues: 0,
        listeRouge: false,
        listeRougeDepuis: null,
        suspenduJusquau: null,
        derniereActivite: maintenant,
        creeLe: maintenant,
      };
      tx.set(refParticipant, nouveau);
    }

    const inscription: Inscription = {
      sortieId: d.sortieId,
      participantId: d.email,
      statut,
      rangAttente,
      jetonHash: empreinte(jeton),
      acceptation: { versionTexte: parametres.versionModalites, accepteLe: maintenant },
      creeLe: maintenant,
      promueLe: null,
      annuleeLe: null,
      annuleePar: null,
      presence: null,
      pointeLe: null,
      pointePar: null,
      jetonEvaluationHash: null,
      evaluee: false,
    };
    tx.set(refInscription, inscription);

    const sortieApres = {
      ...sortie,
      nbConfirmes: (majSortie.nbConfirmes as number) ?? sortie.nbConfirmes,
      nbAttente: (majSortie.nbAttente as number) ?? sortie.nbAttente,
    };
    return { statut, sortie: versPublic(d.sortieId, sortieApres) };
  });

  const position =
    resultat.statut === 'attente' ? await positionEnAttente(d.sortieId, refInscription.id) : null;

  // 4. E-mail de confirmation (un échec d'envoi n'annule pas l'inscription)
  const email = emailConfirmation(d.prenom, resultat.sortie, resultat.statut, position, jeton, parametres);
  const envoi = await envoyerEmailUneFois('confirmation', refInscription.id, {
    a: d.email,
    nom: `${d.prenom} ${d.nom}`,
    ...email,
  });

  return {
    statut: resultat.statut,
    position,
    jeton,
    emailEnvoye: envoi === 'envoye',
    sortie: resultat.sortie,
  };
}

/** Place dans la liste d'attente (1 = la prochaine personne servie). */
async function positionEnAttente(sortieId: string, inscriptionId: string): Promise<number | null> {
  const snap = await db()
    .collection(COLLECTIONS.inscriptions)
    .where('sortieId', '==', sortieId)
    .where('statut', '==', 'attente')
    .get();
  const rangs = snap.docs
    .map((doc) => ({ id: doc.id, rang: (doc.data() as Inscription).rangAttente ?? 0 }))
    .sort((a, b) => a.rang - b.rang);
  const i = rangs.findIndex((r) => r.id === inscriptionId);
  return i >= 0 ? i + 1 : null;
}

/** Retrouve une inscription à partir du jeton du lien personnel. */
export async function lireParJeton(jeton: string) {
  const snap = await db()
    .collection(COLLECTIONS.inscriptions)
    .where('jetonHash', '==', empreinte(jeton))
    .limit(1)
    .get();
  const doc = snap.docs[0];
  if (!doc) return null;
  const ins = doc.data() as Inscription;

  const [docSortie, docParticipant, parametres] = await Promise.all([
    db().collection(COLLECTIONS.sorties).doc(ins.sortieId).get(),
    db().collection(COLLECTIONS.participants).doc(ins.participantId).get(),
    lireParametres(),
  ]);
  const sortie = normaliserSortie(docSortie.data());
  if (!sortie) return null;

  const limite = sortie.debut.toMillis() - parametres.delaiAnnulationHeures * 3_600_000;
  return {
    id: doc.id,
    statut: ins.statut,
    position: ins.statut === 'attente' ? await positionEnAttente(ins.sortieId, doc.id) : null,
    prenom: (docParticipant.data() as Participant | undefined)?.prenom ?? '',
    // Liste d'attente : annulable jusqu'au début. Place confirmée : jusqu'à H-4.
    peutAnnuler:
      ins.statut === 'attente'
        ? Date.now() < sortie.debut.toMillis()
        : ins.statut === 'confirmee' && Date.now() < limite,
    limiteAnnulation: new Date(limite).toISOString(),
    sortie: versPublic(ins.sortieId, sortie),
  };
}

function emailConfirmation(
  prenom: string,
  s: SortiePublique,
  statut: StatutInscription,
  position: number | null,
  jeton: string,
  p: Parametres,
) {
  const lien = lienPersonnel(jeton);
  const enAttente = statut === 'attente';
  const sujet = enAttente
    ? `Liste d'attente : ${s.titre}`
    : `Inscription confirmée : ${s.titre}`;
  const intro = enAttente
    ? `La sortie est complète : vous êtes <strong>n° ${position ?? '?'}</strong> sur la liste d'attente. Si une place se libère, vous serez automatiquement inscrit(e) et prévenu(e) par e-mail.`
    : 'Votre place est réservée. Nous comptons sur votre présence !';
  const regle = `Vous pouvez annuler votre réservation jusqu'à ${p.delaiAnnulationHeures} heures avant le début de l'activité à l'aide de votre lien personnel. Au-delà de ce délai, merci de contacter l'équipe organisatrice.`;

  const html = mise_en_page(
    enAttente ? "Vous êtes sur la liste d'attente" : 'Inscription confirmée',
    `<p>Bonjour ${h(prenom)},</p>
<p>${intro}</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:16px 0;background:#f5f0fd;border-radius:12px;width:100%"><tr><td style="padding:16px">
<strong style="font-size:17px">${h(s.titre)}</strong><br>
📅 ${h(s.dateTexte)} à ${h(s.heureTexte)}<br>
📍 ${h(s.lieu)}${s.prix ? `<br>💶 ${h(s.prix)}` : ''}
</td></tr></table>
<p>${h(regle)}</p>
<p style="text-align:center;margin:24px 0"><a href="${h(lien)}" style="background:#FFF34C;color:#2b2140;padding:14px 24px;border-radius:999px;font-weight:bold;text-decoration:none;display:inline-block">Gérer mon inscription</a></p>
<p style="font-size:13px;color:#6b5f80">Ce lien est personnel : ne le transférez pas.</p>
<p>À bientôt,<br>L'équipe de l'ANA</p>`,
  );

  const texte = `Bonjour ${prenom},

${enAttente ? `La sortie est complète : vous êtes n° ${position ?? '?'} sur la liste d'attente. Si une place se libère, vous serez automatiquement inscrit(e) et prévenu(e) par e-mail.` : 'Votre place est réservée. Nous comptons sur votre présence !'}

${s.titre}
${s.dateTexte} à ${s.heureTexte}
${s.lieu}${s.prix ? `\n${s.prix}` : ''}

${regle}

Gérer mon inscription : ${lien}
(Ce lien est personnel : ne le transférez pas.)

À bientôt,
L'équipe de l'ANA`;

  return { sujet, html, texte };
}
