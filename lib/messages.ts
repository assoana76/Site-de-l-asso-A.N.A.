import 'server-only';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { h, mise_en_page } from './email';
import { COLLECTIONS, type CleModele } from './modele';

/**
 * Modèles des messages automatiques, modifiables dans l'espace organisateurs
 * (Paramètres > Modèles de messages). Les variables entre accolades sont remplacées :
 * {prenom} {titre} {date} {heure} {lieu} {consignes} {limite} {lien} {lienEvaluation} {autresSorties} {site}
 */
export type ModeleModifiable = {
  cle: CleModele;
  nom: string;
  canal: 'email' | 'sms';
  sujet: string | null;
  corps: string;
};

export const MODELES_DEFAUT: ModeleModifiable[] = [
  {
    cle: 'rappel_veille',
    nom: 'E-mail de rappel la veille',
    canal: 'email',
    sujet: 'Rappel : {titre}, demain à {heure}',
    corps: `Bonjour {prenom},

Petit rappel : vous êtes inscrit(e) à « {titre} », le {date} à {heure}.
Lieu : {lieu}
{consignes}

En cas d'empêchement, vous pouvez encore annuler jusqu'au {limite} grâce à votre lien personnel : {lien}
Au-delà, merci de prévenir l'association à assoana76@gmail.com : une autre personne pourra profiter de votre place.

À demain !
L'équipe de l'ANA`,
  },
  {
    cle: 'rappel_h1',
    nom: "E-mail de rappel une heure avant",
    canal: 'email',
    sujet: "C'est bientôt : {titre} à {heure}",
    corps: `Bonjour {prenom},

Rendez-vous dans une heure environ pour « {titre} », à {heure}.
Lieu : {lieu}
{consignes}

En cas d'empêchement de dernière minute, prévenez l'association à assoana76@gmail.com.

À tout à l'heure !
L'équipe de l'ANA`,
  },
  {
    cle: 'questionnaire',
    nom: 'E-mail du questionnaire après la sortie',
    canal: 'email',
    sujet: 'Votre avis sur « {titre} »',
    corps: `Bonjour {prenom},

Merci d'avoir participé à « {titre} » ! Pouvez-vous nous donner votre avis ? Cela prend environ deux minutes :
{lienEvaluation}

Vos commentaires restent confidentiels : seuls les organisateurs les lisent. Seule la note moyenne peut être affichée sur le site.

Au plaisir de vous revoir,
L'équipe de l'ANA`,
  },
  {
    cle: 'autres_sorties',
    nom: "E-mail « autres sorties » aux personnes restées en liste d'attente",
    canal: 'email',
    sujet: "D'autres sorties vous attendent",
    corps: `Bonjour {prenom},

Aucune place ne s'est finalement libérée pour « {titre} », nous en sommes désolés. Voici nos prochaines sorties :

{autresSorties}

Pour vous inscrire : {site}

L'équipe de l'ANA`,
  },
  {
    cle: 'sms_absent',
    nom: 'SMS du lendemain aux absents non signalés',
    canal: 'sms',
    sujet: null,
    corps:
      "Bonjour, nous avons constaté votre absence à la sortie organisée par l'ANA. Une place vous avait été réservée et une autre personne aurait pu en profiter. Lorsque vous vous inscrivez, nous comptons sur votre présence ou sur un désistement dès que possible en cas d'empêchement. Cela nous aide à organiser les activités et à permettre à d'autres personnes de participer. Au plaisir de vous retrouver lors d'une prochaine sortie. L'équipe de l'ANA.",
  },
  {
    cle: 'sms_rappel_veille',
    nom: 'SMS de rappel la veille',
    canal: 'sms',
    sujet: null,
    corps: "ANA : rappel, {titre} demain à {heure}, {lieu}. Empêchement ? Annulez avant le {limite} : {lien}",
  },
  {
    cle: 'sms_rappel_h1',
    nom: 'SMS de rappel une heure avant',
    canal: 'sms',
    sujet: null,
    corps: "ANA : {titre} commence à {heure}, {lieu}. À tout à l'heure !",
  },
];

/** Modèle en vigueur : version modifiée par les organisateurs, sinon le texte par défaut. */
export async function lireModele(cle: CleModele): Promise<ModeleModifiable> {
  const defaut = MODELES_DEFAUT.find((m) => m.cle === cle);
  if (!defaut) throw new Error(`Modèle inconnu : ${cle}`);
  const doc = await db().collection(COLLECTIONS.modelesMessages).doc(cle).get();
  const d = doc.data() as { sujet?: string | null; corps?: string } | undefined;
  return { ...defaut, sujet: d?.sujet ?? defaut.sujet, corps: d?.corps || defaut.corps };
}

export async function listerModeles(): Promise<(ModeleModifiable & { modifie: boolean })[]> {
  const snap = await db().collection(COLLECTIONS.modelesMessages).get();
  const perso = new Map<string, { sujet?: string | null; corps?: string }>(
    snap.docs.map((d) => [d.id, d.data() as { sujet?: string | null; corps?: string }]),
  );
  return MODELES_DEFAUT.map((m) => {
    const p = perso.get(m.cle);
    return { ...m, sujet: p?.sujet ?? m.sujet, corps: p?.corps || m.corps, modifie: Boolean(p) };
  });
}

export async function enregistrerModele(cle: CleModele, sujet: string | null, corps: string | null, uid: string) {
  const ref = db().collection(COLLECTIONS.modelesMessages).doc(cle);
  if (corps === null) {
    await ref.delete(); // retour au texte par défaut
    return;
  }
  await ref.set({ sujet, corps, modifieLe: Timestamp.now(), modifiePar: uid });
}

/** Remplace les variables {xxx}. Une variable vide supprime sa ligne si elle est seule dessus. */
export function remplir(modele: string, v: Record<string, string>): string {
  return modele
    .split('\n')
    .filter((ligne) => !/^\s*\{(\w+)\}\s*$/.test(ligne) || (v[ligne.trim().slice(1, -1)] ?? '').trim() !== '')
    .join('\n')
    .replace(/\{(\w+)\}/g, (tout, nom: string) => (nom in v ? v[nom] : tout));
}

/** Transforme un message texte en e-mail HTML aux couleurs de l'ANA (liens cliquables). */
export function texteVersHtml(titre: string, texte: string): string {
  const paragraphes = texte
    .split(/\n{2,}/)
    .map((p) =>
      h(p)
        .replace(/(https?:\/\/[^\s<]+)/g, (url) => {
          const propre = url.replace(/[).,;]+$/, '');
          return `<a href="${propre}" style="color:#9457E2;font-weight:bold">${propre}</a>${url.slice(propre.length)}`;
        })
        .replace(/\n/g, '<br>'),
    )
    .map((p) => `<p>${p}</p>`)
    .join('\n');
  return mise_en_page(titre, paragraphes);
}
