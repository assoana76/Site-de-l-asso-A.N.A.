import { NextResponse, after } from 'next/server';
import { z } from 'zod';
import { annulerInscription, ErreurAnnulation, promouvoir } from '@/lib/annulation';
import {
  connecter,
  COOKIE_SESSION,
  creerOrganisateur,
  DUREE_SESSION_MS,
  envoyerLienMotDePasse,
  envoyerMotDePasseProvisoire,
  ErreurAcces,
  exigerOrganisateur,
  modifierOrganisateur,
  supprimerOrganisateur,
  verifierOrigine,
  type OrganisateurConnecte,
} from '@/lib/auth-admin';
import { depuisSaisieParis } from '@/lib/dates';
import { oublierEnvoi } from '@/lib/envois';
import { creerArticle, modifierArticle, supprimerArticle, tousLesArticles } from '@/lib/articles';
import { ecarterAvis, ErreurEvaluation, retablirAvis, statistiques, supprimerAvis } from '@/lib/evaluations';
import { envoyerQuestionnairesMaintenant } from '@/lib/taches';
import { creerReunion, envoyerConvocations, listerReunions, lireReunion, modifierReunion, repondreReunion, annulerEtSupprimerReunion } from '@/lib/reunions';
import { db } from '@/lib/firebase-admin';
import { commenterIdee, creerIdee, listerIdees, modifierIdee, supprimerCommentaireIdee, supprimerIdee } from '@/lib/idees';
import { journaliser } from '@/lib/journal';
import { enregistrerModele, listerModeles, MODELES_DEFAUT } from '@/lib/messages';
import { COLLECTIONS, PARAMETRES_DEFAUT, type CleModele, type Organisateur, type Participant } from '@/lib/modele';
import { lireParametres } from '@/lib/parametres';
import { enregistrerPhoto, ErreurPhoto } from '@/lib/photos';
import { MAX_ALBUM } from '@/lib/sorties';
import { ErreurSauvegarde, exporterDonnees, exporterPhotos, restaurerLot } from '@/lib/sauvegarde';
import { ErreurDiscussion, LONGUEUR_MAX, lireDiscussionAdmin, modererMessage, publierOrganisateur } from '@/lib/discussions';
import { lireReglagesSite, modifierReglagesSite, MAX_FAQ, MAX_PARTENAIRES, MAX_PHOTOS_ACCUEIL } from '@/lib/site';
import { chercherAdresse, COULEURS_RUBRIQUES, corrigerPosition, dansLaZone, lireCarte, MAX_LIEUX, MAX_RUBRIQUES, modifierLieux, oublierPosition, placerSortiesManquantes, sortiesSurLaCarte } from '@/lib/carte';
import { ipClient, verifierLimite } from '@/lib/securite';
import { statistiquesActivite } from '@/lib/statistiques';
import { enregistrerProjet, ErreurProjet, listerProjets, ordonnerProjets, retirerProjet } from '@/lib/projets';
import {
  creerSortie,
  ErreurSortie,
  exportCsv,
  inscritsDeSortie,
  listerSortiesAdmin,
  lireSortieAdmin,
  modifierSortie,
  supprimerSortie,
  vueEnsemble,
  modifierAlbum,
  ecrireAuxInscrits,
} from '@/lib/sorties-admin';
import {
  ajouterCommentaire,
  effacerParticipant,
  enregistrerDecision,
  ErreurSuivi,
  exporterParticipant,
  ficheParticipant,
  listerParticipants,
  nomsOrganisateurs,
  pointer,
  rectifier,
  supprimerCommentaire,
} from '@/lib/suivi';

/**
 * API DE L'ESPACE ORGANISATEURS : /api/admin?c=<chemin>
 * Toutes les routes, sauf connexion / déconnexion / mot de passe oublié, exigent
 * une session valide. Les routes marquées "admin" sont réservées aux administrateurs.
 */
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

type Ctx = { req: Request; url: URL; p: string[]; org: OrganisateurConnecte; corps: () => Promise<unknown> };
type Gestionnaire = (c: Ctx) => Promise<Response>;
type Route = { methode: string; motif: string; admin?: boolean; f: Gestionnaire };

/**
 * Membres actifs : accès limité à l'organisation des sorties.
 * Tout ce qui n'est pas dans cette liste leur est refusé (participants, liste rouge, articles,
 * évaluations, exports, paramètres…).
 */
const AUTORISE_MEMBRE = new Set([
  'GET moi',
  'PATCH moi',
  'GET tableau',
  'GET sorties',
  'POST sorties',
  'GET sorties/:id',
  'GET projets',
  'POST projets',
  'PUT projets/:id',
  'DELETE projets/:id',
  'PUT projets-ordre',
  'PATCH sorties/:id',
  'DELETE sorties/:id',
  'PUT sorties/:id/album',
  'GET sorties/:id/discussion',
  'POST sorties/:id/discussion',
  'GET sorties/:id/inscrits',
  'POST sorties/:id/questionnaire',
  'POST inscriptions/:id/presence',
  'GET idees',
  'POST idees',
  'POST idees/:id/commentaires',
  'POST photos',
  'GET site',
  'GET reunions',
  'GET reunions/:id',
  'POST reunions/:id/reponse',
]);

const json = (x: unknown, status = 200) => NextResponse.json(x, { status, headers: { 'Cache-Control': 'no-store' } });
const col = (nom: keyof typeof COLLECTIONS) => db().collection(COLLECTIONS[nom]);
const iso = (t: { toDate(): Date } | null | undefined) => t?.toDate().toISOString() ?? null;

/**
 * Numéros de téléphone : tant que le réglage « afficherTelephones » est désactivé,
 * ils sont retirés de TOUTES les réponses envoyées à l'espace organisateurs
 * (ils restent stockés pour les SMS éventuels et le droit d'accès des personnes).
 */
async function telephonesVisibles(): Promise<boolean> {
  return (await lireParametres()).afficherTelephones === true;
}
function sansTelephone<T extends { telephone?: string }>(x: T, visible: boolean): T {
  return visible ? x : { ...x, telephone: '' };
}

/* ---------- Schémas de validation ---------- */
const texte = (max: number) => z.string().trim().max(max);

const SCHEMA_PROJET = z.object({
  titre: texte(120).min(3, 'Titre trop court'),
  categorie: texte(60).default(''),
  description: texte(5000).default(''),
  lieu: texte(200).default(''),
  periode: texte(80).default(''),
  photoUrl: z
    .string()
    .trim()
    .max(500)
    .refine((u) => !u || u.startsWith('/') || u.startsWith('https://'), 'Adresse de photo invalide')
    .default(''),
  publie: z.boolean().default(false),
});
const ID_QUESTIONS = ['qualitePrix', 'duree', 'difficulte', 'connu', 'similaire', 'souhaits', 'remarques'] as const;

const schemaSortie = z.object({
  titre: texte(120).min(1),
  categorie: texte(60).default(''),
  description: texte(3000).default(''),
  lieu: texte(200).min(1),
  debut: z.string().transform((s, ctx) => {
    const d = depuisSaisieParis(s);
    if (!d) ctx.addIssue({ code: 'custom', message: 'Date invalide' });
    return d as Date;
  }),
  photoUrl: z
    .string()
    .trim()
    .max(500)
    .refine((u) => u === '' || u.startsWith('/') || u.startsWith('https://'), 'Adresse de photo invalide')
    .transform((u) => u || null)
    .default(''),
  consignes: texte(1000).default(''),
  prix: texte(60).transform((x) => x || null).default(''),
  places: z.coerce.number().int().min(1).max(1000),
  attenteMax: z.coerce.number().int().min(0).max(1000),
  publiee: z.boolean().default(false),
  questionsFacultatives: z.array(z.enum(ID_QUESTIONS)).default([]),
});

const urlFacultative = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((u) => u === '' || u.startsWith('/') || u.startsWith('https://') || u.startsWith('http://'), 'Adresse invalide')
    .transform((u) => u || null)
    .default('');

const schemaReunion = z.object({
  titre: texte(140).min(1),
  type: z.enum(['assemblee_generale', 'preparation_sorties', 'reunion_bureau', 'autre']),
  debut: z.string().transform((s, ctx) => {
    const d = depuisSaisieParis(s);
    if (!d) ctx.addIssue({ code: 'custom', message: 'Date et heure de début invalides' });
    return d as Date;
  }),
  fin: z.string().nullable().optional().transform((s, ctx) => {
    if (s === undefined) return undefined;
    if (s === null || s === '') return null;
    const d = depuisSaisieParis(s);
    if (!d) ctx.addIssue({ code: 'custom', message: 'Date et heure de fin invalides' });
    return d as Date;
  }),
  lieu: texte(240).default(''),
  visio: z.string().trim().max(500).refine((u) => !u || /^https:\/\//i.test(u), 'Le lien de visioconférence doit commencer par https://').default(''),
  ordreDuJour: z.array(texte(300).min(1)).max(30).default([]),
});
const schemaMajReunion = schemaReunion.partial().extend({
  compteRendu: texte(10000).optional(),
  decisions: z.array(z.object({
    texte: texte(1000).min(1),
    responsable: texte(120).default(''),
    echeance: texte(30).default(''),
  })).max(50).optional(),
});

const schemaArticle = z.object({
  rubrique: z.enum(['agglomeration', 'bons_plans', 'presse']),
  titre: texte(150).min(1),
  resume: texte(400).default(''),
  contenu: texte(15000).default(''), // obligatoire sauf pour la presse (vérifié à l'enregistrement)
  photoUrl: urlFacultative(500),
  lien: urlFacultative(500),
  media: texte(100).default(''),
  dateParution: z
    .string()
    .trim()
    .refine((d) => d === '' || /^\d{4}-\d{2}-\d{2}$/.test(d), 'Date invalide')
    .transform((d) => d || null)
    .default(''),
  publie: z.boolean().default(false),
});

/** Règles propres à chaque rubrique */
function verifierArticle(d: { rubrique?: string; contenu?: string; photoUrl?: string | null; lien?: string | null }) {
  if (d.rubrique === 'presse') {
    if (d.photoUrl === null && d.lien === null)
      throw new ErreurSuivi("Ajoutez au moins une photo de l'article ou le lien vers le site du journal.");
  } else if (d.rubrique && d.contenu !== undefined && !d.contenu.trim()) {
    throw new ErreurSuivi("Le texte de l'article est obligatoire.");
  }
}

const schemaParametres = z.object({
  delaiAnnulationHeures: z.coerce.number().int().min(0).max(72),
  modePromotionTardive: z.enum(['automatique', 'arret_h4', 'manuel']),
  seuilAlerteAbsences: z.coerce.number().int().min(1).max(20),
  seuilListeRouge: z.coerce.number().int().min(1).max(20),
  placesParDefaut: z.coerce.number().int().min(1).max(1000),
  attenteParDefaut: z.coerce.number().int().min(0).max(1000),
  texteModalites: texte(1000).min(10),
  conservationMois: z.coerce.number().int().min(6).max(120),
  envoyerAutresSorties: z.boolean(),
  smsActifs: z.boolean(),
  afficherTelephones: z.boolean().default(false),
  delaiQuestionnaireHeures: z.coerce.number().int().min(0).max(72).default(3),
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function lireCorps<T>(c: Ctx, schema: z.ZodType<T, z.ZodTypeDef, any>): Promise<T> {
  const r = schema.safeParse(await c.corps());
  if (!r.success) {
    const i = r.error.issues[0];
    throw new ErreurSuivi(`Champ « ${i?.path.join('.') || '?'} » : ${i?.message ?? 'invalide'}`);
  }
  return r.data;
}

/* ---------- Routes ---------- */
const routes: Route[] = [
  { methode: 'GET', motif: 'moi', f: async ({ org }) => json({ prenom: org.prenom, role: org.role, email: org.email, uid: org.uid }) },
  {
    // Chacun peut corriger son propre prénom et sa fonction
    methode: 'PATCH',
    motif: 'moi',
    f: async (c) => {
      const d = await lireCorps(c, z.object({ prenom: texte(60).min(1), fonction: texte(80) }).partial());
      await modifierOrganisateur(c.org, c.org.uid, d);
      return json({ ok: true });
    },
  },
  {
    methode: 'GET',
    motif: 'tableau',
    f: async ({ org }) => {
      const t = await vueEnsemble();
      // Membre actif : pas d'alertes nominatives (absences) ni de suivi des envois
      return json(org.role === 'membre' ? { ...t, alertes: [], envoisEnEchec: 0 } : t);
    },
  },

  // --- Réunions d'équipe ---
  { methode: 'GET', motif: 'reunions', f: async ({ org }) => json({ reunions: await listerReunions(org.uid) }) },
  {
    methode: 'POST',
    motif: 'reunions',
    f: async (c) => {
      const d = await lireCorps(c, schemaReunion);
      if (d.fin && d.fin.getTime() < d.debut.getTime()) throw new ErreurSuivi("L'heure de fin doit être postérieure au début.");
      const resultat = await creerReunion({ ...d, fin: d.fin ?? null }, c.org.uid);
      after(async () => {
        try {
          const bilan = await envoyerConvocations(resultat.id);
          console.info('[reunions] convocations envoyées', { reunionId: resultat.id, ...bilan });
        } catch (e) {
          console.error('[reunions] échec envoi différé des convocations', resultat.id, e);
        }
      });
      await journaliser(c.org.uid, 'creation_reunion', `reunions/${resultat.id}`, { titre: d.titre, invitations: resultat.invites, envoiDiffere: true });
      return json({ ...resultat, message: 'Réunion créée. Les convocations sont envoyées en arrière-plan.' }, 201);
    },
  },
  {
    methode: 'GET',
    motif: 'reunions/:id',
    f: async ({ p, org }) => {
      const reunion = await lireReunion(p[0], org.uid);
      return reunion ? json({ reunion }) : json({ erreur: 'Réunion introuvable' }, 404);
    },
  },
  {
    methode: 'PATCH',
    motif: 'reunions/:id',
    f: async (c) => {
      const d = await lireCorps(c, schemaMajReunion);
      if (d.debut && d.fin && d.fin.getTime() < d.debut.getTime()) throw new ErreurSuivi("L'heure de fin doit être postérieure au début.");
      await modifierReunion(c.p[0], d);
      await journaliser(c.org.uid, 'modification_reunion', `reunions/${c.p[0]}`);
      return json({ ok: true });
    },
  },
  {
    methode: 'DELETE',
    motif: 'reunions/:id',
    f: async ({ p, org }) => {
      const resultat = await annulerEtSupprimerReunion(p[0]);
      await journaliser(org.uid, 'suppression_reunion', `reunions/${p[0]}`, resultat);
      return json({ ok: true, ...resultat });
    },
  },
  {
    methode: 'POST',
    motif: 'reunions/:id/reponse',
    f: async (c) => {
      const d = await lireCorps(c, z.object({ reponse: z.enum(['present', 'absent']) }));
      await repondreReunion(c.p[0], c.org.uid, d.reponse);
      return json({ ok: true });
    },
  },

  // --- Sorties ---
  { methode: 'GET', motif: 'sorties', f: async () => json({ sorties: await listerSortiesAdmin(), parametres: await lireParametres() }) },
  {
    methode: 'POST',
    motif: 'sorties',
    f: async (c) => json({ id: await creerSortie(await lireCorps(c, schemaSortie), c.org.uid) }, 201),
  },
  {
    methode: 'GET',
    motif: 'sorties/:id',
    f: async ({ p }) => {
      const s = await lireSortieAdmin(p[0]);
      return s ? json({ sortie: s }) : json({ erreur: 'Sortie introuvable' }, 404);
    },
  },
  {
    methode: 'PATCH',
    motif: 'sorties/:id',
    f: async (c) => json(await modifierSortie(c.p[0], await lireCorps(c, schemaSortie.partial()), c.org.uid)),
  },
  {
    methode: 'DELETE',
    motif: 'sorties/:id',
    f: async (c) => {
      const r = await supprimerSortie(c.p[0], c.org.uid, {
        force: c.url.searchParams.get('force') === '1',
        prevenir: c.url.searchParams.get('prevenir') === '1',
        estAdmin: c.org.role === 'admin',
      });
      return json({ ok: true, ...r });
    },
  },
  {
    methode: 'PUT',
    motif: 'sorties/:id/album',
    f: async (c) => {
      const d = await lireCorps(
        c,
        z.object({
          album: z
            .array(z.string().trim().max(500).refine((u) => u.startsWith('/') || u.startsWith('https://'), 'Adresse de photo invalide'))
            .max(MAX_ALBUM, `${MAX_ALBUM} photos au maximum par sortie`),
        }),
      );
      return json({ ok: true, album: await modifierAlbum(c.p[0], d.album, c.org.uid) });
    },
  },
  // --- Discussion de la sortie ---
  { methode: 'GET', motif: 'sorties/:id/discussion', f: async ({ p }) => json({ messages: await lireDiscussionAdmin(p[0]) }) },
  {
    methode: 'POST',
    motif: 'sorties/:id/discussion',
    f: async (c) => {
      const d = await lireCorps(c, z.object({ texte: z.string().max(LONGUEUR_MAX), prevenir: z.boolean().default(false) }));
      return json({ ok: true, ...(await publierOrganisateur(c.p[0], c.org, d.texte, d.prevenir)) }, 201);
    },
  },
  {
    methode: 'DELETE',
    motif: 'discussions/:id',
    f: async ({ p, org }) => {
      await modererMessage(p[0], org.uid);
      return json({ ok: true });
    },
  },
  {
    methode: 'GET',
    motif: 'sorties/:id/inscrits',
    f: async ({ p, org }) => {
      const v = await telephonesVisibles();
      const liste = (await inscritsDeSortie(p[0])).map((i) => sansTelephone(i, v));
      // Membre actif : nom et prénom seulement, pour le pointage (pas d'e-mail ni d'historique)
      if (org.role === 'membre')
        return json({
          inscrits: liste.map((i) => {
            const r = { ...(i as Record<string, unknown>) };
            for (const k of ['email', 'telephone', 'participantId', 'absences', 'listeRouge', 'suspendu', 'engagementAccepteLe']) delete r[k];
            return r;
          }),
        });
      return json({ inscrits: liste });
    },
  },
  {
    methode: 'GET',
    motif: 'sorties/:id/export',
    f: async ({ p, org }) => {
      const { nom, contenu } = await exportCsv(p[0], org.uid, await telephonesVisibles());
      return new Response(contenu, {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${nom}"`,
          'Cache-Control': 'no-store',
        },
      });
    },
  },
  {
    methode: 'POST',
    motif: 'sorties/:id/questionnaire',
    f: async ({ p, org }) => {
      const r = await envoyerQuestionnairesMaintenant(p[0]);
      await journaliser(org.uid, 'envoi_questionnaire_manuel', `sorties/${p[0]}`, { envoyes: r.envoyes });
      return json(r);
    },
  },
  {
    methode: 'POST',
    motif: 'sorties/:id/promouvoir',
    f: async ({ p, org }) => {
      const r = await promouvoir(p[0]);
      await journaliser(org.uid, 'promotion_liste_attente', `sorties/${p[0]}`, r);
      return json(r);
    },
  },

  {
    methode: 'POST',
    motif: 'sorties/:id/message',
    f: async (c) => {
      const d = await lireCorps(
        c,
        z.object({
          objet: texte(150).min(3, 'Objet trop court'),
          texte: texte(5000).min(10, 'Message trop court'),
          destinataires: z.enum(['confirmes', 'tous']).default('confirmes'),
        }),
      );
      return json(await ecrireAuxInscrits(c.p[0], d, c.org.uid));
    },
  },

  // --- Inscriptions ---
  {
    methode: 'POST',
    motif: 'inscriptions/:id/presence',
    f: async (c) => {
      const { presence } = await lireCorps(
        c,
        z.object({ presence: z.enum(['present', 'absent_prevenu', 'absent_non_prevenu']).nullable() }),
      );
      return json(await pointer(c.p[0], presence, c.org.uid));
    },
  },
  {
    methode: 'POST',
    motif: 'inscriptions/:id/annuler',
    f: async ({ p, org }) => {
      const r = await annulerInscription(p[0], 'organisateur');
      await journaliser(org.uid, 'annulation_par_organisateur', `inscriptions/${p[0]}`);
      return json(r);
    },
  },
  {
    methode: 'POST',
    motif: 'inscriptions/:id/promouvoir',
    f: async ({ p, org }) => {
      const doc = await col('inscriptions').doc(p[0]).get();
      if (!doc.exists) return json({ erreur: 'Inscription introuvable' }, 404);
      const r = await promouvoir(String(doc.data()!.sortieId), p[0]);
      await journaliser(org.uid, 'promotion_manuelle', `inscriptions/${p[0]}`);
      return json(r);
    },
  },

  // --- Participants, suivi, liste rouge ---
  {
    methode: 'GET',
    motif: 'participants',
    f: async ({ url }) => {
      const v = await telephonesVisibles();
      // la recherche ne porte sur le téléphone que s'il est visible
      const q = url.searchParams.get('q') ?? '';
      const liste = await listerParticipants(v || /[a-zA-Z@]/.test(q) || !q.trim() ? q : '§aucun§');
      return json({ participants: liste.map((x) => sansTelephone(x, v)) });
    },
  },
  {
    methode: 'GET',
    motif: 'participants/:id',
    f: async ({ p }) => {
      const f = await ficheParticipant(p[0]);
      return f ? json({ participant: sansTelephone(f, await telephonesVisibles()) }) : json({ erreur: 'Participant introuvable' }, 404);
    },
  },
  {
    methode: 'PATCH',
    motif: 'participants/:id',
    f: async (c) => {
      const d = await lireCorps(
        c,
        z.object({ prenom: texte(60).min(1), nom: texte(60).min(1), telephone: texte(25).min(6) }).partial(),
      );
      if (d.telephone !== undefined && !(await telephonesVisibles())) delete d.telephone;
      await rectifier(c.p[0], d, c.org.uid);
      return json({ ok: true });
    },
  },
  {
    methode: 'DELETE',
    motif: 'participants/:id',
    admin: true,
    f: async ({ p, org }) => {
      await effacerParticipant(p[0], org.uid);
      return json({ ok: true });
    },
  },
  { methode: 'GET', motif: 'participants/:id/export', f: async ({ p, org }) => json(await exporterParticipant(p[0], org.uid)) },
  {
    methode: 'POST',
    motif: 'participants/:id/commentaires',
    f: async (c) => {
      const d = await lireCorps(c, z.object({ sortieId: z.string().min(1).max(120), texte: texte(2000).min(1) }));
      return json({ id: await ajouterCommentaire(c.p[0], d.sortieId, d.texte, c.org.uid) }, 201);
    },
  },
  {
    methode: 'DELETE',
    motif: 'commentaires/:id',
    f: async ({ p, org }) => {
      await supprimerCommentaire(p[0], org.uid);
      return json({ ok: true });
    },
  },
  {
    methode: 'POST',
    motif: 'participants/:id/decisions',
    f: async (c) => {
      const d = await lireCorps(
        c,
        z.object({
          decision: z.enum(['maintien', 'avertissement', 'suspension', 'levee']),
          motif: texte(2000).min(3),
          suspensionJusquau: z.string().nullable().default(null),
        }),
      );
      const fin = d.suspensionJusquau ? depuisSaisieParis(`${d.suspensionJusquau}T23:59`) : null;
      await enregistrerDecision(c.p[0], d.decision, d.motif, fin, c.org.uid);
      return json({ ok: true }, 201);
    },
  },
  {
    methode: 'GET',
    motif: 'liste-rouge',
    f: async () => {
      const p = await lireParametres();
      const snap = await col('participants').where('absencesNonPrevenues', '>=', p.seuilAlerteAbsences).get();
      return json({
        seuils: { alerte: p.seuilAlerteAbsences, listeRouge: p.seuilListeRouge },
        participants: snap.docs
          .map((d) => {
            const x = d.data() as Participant;
            return {
              id: d.id,
              prenom: x.prenom,
              nom: x.nom,
              email: x.email,
              absences: x.absencesNonPrevenues,
              listeRouge: Boolean(x.listeRouge),
              listeRougeDepuis: iso(x.listeRougeDepuis),
              suspenduJusquau: iso(x.suspenduJusquau),
            };
          })
          .sort((a, b) => Number(b.listeRouge) - Number(a.listeRouge) || b.absences - a.absences),
      });
    },
  },

  // --- Boîte à idées ---
  { methode: 'GET', motif: 'idees', f: async () => json({ idees: await listerIdees() }) },
  {
    methode: 'POST',
    motif: 'idees',
    f: async (c) => {
      const d = await lireCorps(
        c,
        z.object({
          titre: texte(150).min(1),
          description: texte(3000).default(''),
          categorie: texte(60).default(''),
          sortieId: z.string().max(120).nullable().default(null),
        }),
      );
      return json({ id: await creerIdee(d, c.org.uid) }, 201);
    },
  },
  {
    methode: 'PATCH',
    motif: 'idees/:id',
    f: async (c) => {
      const d = await lireCorps(
        c,
        z
          .object({
            titre: texte(150).min(1),
            description: texte(3000),
            categorie: texte(60),
            sortieId: z.string().max(120).nullable(),
            etat: z.enum(['nouvelle', 'a_etudier', 'retenue', 'realisee', 'refusee']),
          })
          .partial(),
      );
      await modifierIdee(c.p[0], d, c.org.uid);
      return json({ ok: true });
    },
  },
  {
    methode: 'DELETE',
    motif: 'idees/:id',
    f: async ({ p, org }) => {
      await supprimerIdee(p[0], org.uid);
      return json({ ok: true });
    },
  },
  {
    methode: 'POST',
    motif: 'idees/:id/commentaires',
    f: async (c) => {
      const d = await lireCorps(c, z.object({ texte: texte(2000).min(1) }));
      await commenterIdee(c.p[0], d.texte, c.org.uid);
      return json({ ok: true }, 201);
    },
  },
  {
    methode: 'DELETE',
    motif: 'idees/:id/commentaires/:cid',
    f: async ({ p, org }) => {
      await supprimerCommentaireIdee(p[0], p[1], org.uid);
      return json({ ok: true });
    },
  },

  // --- Articles (menu « Découvrir ») ---
  { methode: 'GET', motif: 'articles', f: async () => json({ articles: await tousLesArticles() }) },
  {
    methode: 'POST',
    motif: 'articles',
    f: async (c) => {
      const d = await lireCorps(c, schemaArticle);
      verifierArticle(d);
      return json({ id: await creerArticle(d, c.org.uid) }, 201);
    },
  },
  {
    methode: 'PATCH',
    motif: 'articles/:id',
    f: async (c) => {
      const d = await lireCorps(c, schemaArticle.partial());
      verifierArticle(d);
      await modifierArticle(c.p[0], d, c.org.uid);
      return json({ ok: true });
    },
  },
  {
    methode: 'DELETE',
    motif: 'articles/:id',
    f: async ({ p, org }) => {
      await supprimerArticle(p[0], org.uid);
      return json({ ok: true });
    },
  },

  // --- Évaluations ---
  { methode: 'GET', motif: 'evaluations', f: async ({ url }) => json(await statistiques(url.searchParams.get('sortieId') || null)) },
  // Modération des avis : écarter (organisateurs et administrateurs), supprimer (administrateurs)
  {
    methode: 'POST',
    motif: 'evaluations/:id/ecarter',
    f: async (c) => {
      const d = await lireCorps(c, z.object({ motif: texte(300).min(3, 'Indiquez le motif (3 caractères au moins).') }));
      await ecarterAvis(c.p[0], d.motif, c.org.uid);
      return json({ ok: true });
    },
  },
  {
    methode: 'POST',
    motif: 'evaluations/:id/retablir',
    f: async ({ p, org }) => {
      await retablirAvis(p[0], org.uid);
      return json({ ok: true });
    },
  },
  {
    methode: 'DELETE',
    motif: 'evaluations/:id',
    f: async (c) => {
      if (c.org.role !== 'admin') return json({ erreur: 'Seul un administrateur peut supprimer définitivement un avis.' }, 403);
      const d = await lireCorps(c, z.object({ motif: texte(300).min(3, 'Indiquez le motif (3 caractères au moins).') }));
      await supprimerAvis(c.p[0], d.motif, c.org.uid);
      return json({ ok: true });
    },
  },

  // --- Photos ---
  {
    methode: 'POST',
    motif: 'photos',
    f: async (c) => {
      const d = await lireCorps(c, z.object({ dataUrl: z.string().max(1_400_000) }));
      return json({ url: await enregistrerPhoto(d.dataUrl) }, 201);
    },
  },

  // --- Photos du site (page d'accueil) ---
  { methode: 'GET', motif: 'site', f: async () => json({ site: await lireReglagesSite() }) },
  {
    methode: 'PUT',
    motif: 'site',
    f: async (c) => {
      const adresse = z
        .string()
        .trim()
        .max(500)
        .refine((u) => u.startsWith('/') || u.startsWith('https://'), 'Adresse de photo invalide');
      const d = await lireCorps(
        c,
        z.object({
          photosAccueil: z.array(adresse).max(MAX_PHOTOS_ACCUEIL, `${MAX_PHOTOS_ACCUEIL} photos au maximum`).optional(),
          dureeDiaporama: z.number().int().min(2).max(20).optional(),
          photoAccueilTexte: texte(200).optional(),
          partenaires: z
            .array(
              z.object({
                nom: texte(60).min(1, 'Nom manquant'),
                type: z.enum(['plateforme', 'partenaire']).default('plateforme'),
                url: z
                  .string()
                  .trim()
                  .max(500)
                  .refine((u) => u.startsWith('https://') || u.startsWith('http://'), 'Adresse invalide : elle doit commencer par https://'),
              }),
            )
            .max(MAX_PARTENAIRES)
            .optional(),
          faq: z
            .array(z.object({ question: texte(200).min(1, 'Question manquante'), reponse: texte(1500).default('') }))
            .max(MAX_FAQ, `${MAX_FAQ} questions au maximum`)
            .optional(),
        }),
      );
      await modifierReglagesSite(d, c.org.uid);
      return json({ ok: true, site: await lireReglagesSite() });
    },
  },

  // --- Sorties en projet (pas encore de date) ---
  { methode: 'GET', motif: 'projets', f: async () => json({ projets: await listerProjets() }) },
  {
    methode: 'POST',
    motif: 'projets',
    f: async (c) => json({ projet: await enregistrerProjet(await lireCorps(c, SCHEMA_PROJET), c.org.uid) }, 201),
  },
  {
    methode: 'PUT',
    motif: 'projets/:id',
    f: async (c) => json({ projet: await enregistrerProjet({ ...(await lireCorps(c, SCHEMA_PROJET)), id: c.p[0] }, c.org.uid) }),
  },
  {
    methode: 'DELETE',
    motif: 'projets/:id',
    f: async (c) => {
      const d = await lireCorps(c, z.object({ raison: z.enum(['supprime', 'transforme']).default('supprime') }));
      await retirerProjet(c.p[0], c.org.uid, d.raison);
      return json({ ok: true });
    },
  },
  {
    methode: 'PUT',
    motif: 'projets-ordre',
    f: async (c) => {
      const d = await lireCorps(c, z.object({ ids: z.array(z.string().max(40)).max(50) }));
      await ordonnerProjets(d.ids, c.org.uid);
      return json({ ok: true });
    },
  },

  // --- Statistiques et « à faire » (Vue d'ensemble) ---
  { methode: 'GET', motif: 'statistiques', f: async () => json(await statistiquesActivite()) },

  // --- Carte de la page « Les bons plans » ---
  {
    methode: 'GET',
    motif: 'carte',
    f: async () => {
      const [{ rubriques, lieux }, sorties] = await Promise.all([lireCarte(), sortiesSurLaCarte()]);
      return json({ rubriques, lieux, sorties, couleurs: COULEURS_RUBRIQUES });
    },
  },
  {
    methode: 'PUT',
    motif: 'carte',
    f: async (c) => {
      const coord = z.number().finite();
      const d = await lireCorps(
        c,
        z.object({
          rubriques: z
            .array(
              z.object({
                id: z.string().regex(/^[a-z0-9-]{2,40}$/, 'Identifiant de rubrique invalide').refine((x) => x !== 'emblematique' && x !== 'sortie'),
                nom: texte(50).min(1, 'Nom de rubrique manquant'),
                description: texte(300).default(''),
                couleur: z.enum(COULEURS_RUBRIQUES as [string, ...string[]]),
              }),
            )
            .max(MAX_RUBRIQUES, `${MAX_RUBRIQUES} rubriques au maximum`)
            .refine((r) => new Set(r.map((x) => x.id)).size === r.length, 'Deux rubriques ont le même identifiant'),
          lieux: z
            .array(
              z
                .object({
                  type: z.string().regex(/^[a-z0-9-]{2,40}$/),
                  nom: texte(80).min(1, 'Nom du lieu manquant'),
                  description: texte(300).default(''),
                  adresse: texte(200).default(''),
                  lat: coord,
                  lng: coord,
                  jours: texte(120).default(''),
                  lien: z
                    .string()
                    .trim()
                    .max(500)
                    .refine((u) => !u || u.startsWith('https://') || u.startsWith('http://'), 'Lien invalide : il doit commencer par https://')
                    .default(''),
                })
                .refine((x) => dansLaZone(x.lat, x.lng), { message: "Un lieu est placé en dehors de Rouen et de son agglomération : vérifiez sa position." }),
            )
            .max(MAX_LIEUX, `${MAX_LIEUX} lieux au maximum`),
        }),
      );
      await modifierLieux(d.rubriques, d.lieux, c.org.uid);
      const n = await lireCarte();
      return json({ ok: true, rubriques: n.rubriques, lieux: n.lieux });
    },
  },
  {
    methode: 'POST',
    motif: 'carte/recherche',
    f: async (c) => {
      const d = await lireCorps(c, z.object({ texte: texte(200).min(2, 'Adresse trop courte') }));
      try {
        const r = await chercherAdresse(d.texte);
        return json({ resultat: r });
      } catch {
        return json({ erreur: 'Le service de cartes ne répond pas. Réessayez dans un instant.' }, 503);
      }
    },
  },
  {
    methode: 'PUT',
    motif: 'carte/position',
    f: async (c) => {
      const d = await lireCorps(
        c,
        z.object({
          texte: z.string().trim().min(1).max(300),
          lat: z.number().finite().nullable(),
          lng: z.number().finite().nullable(),
          automatique: z.boolean().default(false),
        }),
      );
      if (d.automatique) await oublierPosition(d.texte);
      else {
        if ((d.lat === null) !== (d.lng === null)) return json({ erreur: 'Position incomplète.' }, 400);
        if (d.lat !== null && d.lng !== null && !dansLaZone(d.lat, d.lng))
          return json({ erreur: 'Cette position est en dehors de Rouen et de son agglomération.' }, 400);
        await corrigerPosition(d.texte, d.lat, d.lng, c.org.uid);
      }
      return json({ ok: true });
    },
  },
  {
    methode: 'POST',
    motif: 'carte/placer',
    f: async () => {
      const r = await placerSortiesManquantes(10).catch((e) => ({ places: 0, erreur: e instanceof Error ? e.message : 'Erreur' }));
      return json({ places: r.places, erreur: r.erreur, sorties: await sortiesSurLaCarte() });
    },
  },

  // --- Paramètres, modèles, comptes, journal (administrateurs) ---
  { methode: 'GET', motif: 'parametres', f: async () => json({ parametres: await lireParametres(), defaut: PARAMETRES_DEFAUT }) },
  {
    methode: 'PUT',
    motif: 'parametres',
    admin: true,
    f: async (c) => {
      const d = await lireCorps(c, schemaParametres);
      const avant = await lireParametres();
      // Le texte d'engagement change : nouvelle version, pour la preuve d'acceptation
      const version =
        d.texteModalites !== avant.texteModalites
          ? `v${(parseInt(avant.versionModalites.replace(/\D/g, ''), 10) || 1) + 1}`
          : avant.versionModalites;
      await col('parametres').doc('general').set({ ...d, versionModalites: version }, { merge: true });
      await journaliser(c.org.uid, 'modification_parametres', 'parametres/general', d);
      return json({ ok: true, versionModalites: version });
    },
  },
  { methode: 'GET', motif: 'modeles', f: async () => json({ modeles: await listerModeles() }) },
  {
    methode: 'PUT',
    motif: 'modeles/:cle',
    admin: true,
    f: async (c) => {
      const cle = c.p[0] as CleModele;
      if (!MODELES_DEFAUT.some((m) => m.cle === cle)) return json({ erreur: 'Modèle inconnu' }, 404);
      const d = await lireCorps(c, z.object({ sujet: texte(200).nullable().default(null), corps: texte(5000).nullable() }));
      await enregistrerModele(cle, d.sujet, d.corps, c.org.uid);
      await journaliser(c.org.uid, 'modification_modele', `modelesMessages/${cle}`);
      return json({ ok: true });
    },
  },
  {
    methode: 'GET',
    motif: 'organisateurs',
    f: async () => {
      const snap = await col('organisateurs').get();
      return json({
        organisateurs: snap.docs.filter((d) => !d.data().supprime).map((d) => {
          const o = d.data() as Organisateur;
          return { uid: d.id, prenom: o.prenom, fonction: o.fonction, email: o.email, role: o.role, actif: o.actif, creeLe: iso(o.creeLe) };
        }),
      });
    },
  },
  {
    methode: 'POST',
    motif: 'organisateurs',
    admin: true,
    f: async (c) => {
      const d = await lireCorps(
        c,
        z.object({
          prenom: texte(60).min(1),
          fonction: texte(80).default(''),
          email: z.string().trim().toLowerCase().email(),
          role: z.enum(['admin', 'organisateur', 'membre']),
        }),
      );
      return json({ uid: await creerOrganisateur(c.org, d) }, 201);
    },
  },
  {
    methode: 'PATCH',
    motif: 'organisateurs/:uid',
    admin: true,
    f: async (c) => {
      const d = await lireCorps(
        c,
        z
          .object({ prenom: texte(60).min(1), fonction: texte(80), role: z.enum(['admin', 'organisateur', 'membre']), actif: z.boolean() })
          .partial(),
      );
      await modifierOrganisateur(c.org, c.p[0], d);
      return json({ ok: true });
    },
  },
  {
    methode: 'DELETE',
    motif: 'organisateurs/:uid',
    admin: true,
    f: async ({ p, org }) => {
      await supprimerOrganisateur(org, p[0]);
      return json({ ok: true });
    },
  },
  {
    methode: 'POST',
    motif: 'organisateurs/:uid/mot-de-passe-provisoire',
    admin: true,
    f: async ({ p, org }) => {
      await envoyerMotDePasseProvisoire(org, p[0]);
      return json({ ok: true });
    },
  },
  {
    methode: 'GET',
    motif: 'journal',
    admin: true,
    f: async () => {
      const [snap, noms] = await Promise.all([col('journalAudit').orderBy('creeLe', 'desc').limit(300).get(), nomsOrganisateurs()]);
      return json({
        entrees: snap.docs.map((d) => {
          const e = d.data();
          return { action: e.action, auteur: noms.get(e.auteurUid) ?? e.auteurUid, cible: e.cible, details: e.details, date: iso(e.creeLe) };
        }),
      });
    },
  },
  {
    methode: 'GET',
    motif: 'envois',
    f: async () => {
      const snap = await col('envois').orderBy('creeLe', 'desc').limit(200).get();
      const v = await telephonesVisibles();
      return json({
        envois: snap.docs.map((d) => {
          const e = d.data();
          const destinataire = e.canal === 'sms' && !v ? '(numéro masqué)' : e.destinataire;
          return { cle: d.id, type: e.type, canal: e.canal, destinataire, statut: e.statut, erreur: e.erreur, date: iso(e.creeLe) };
        }),
      });
    },
  },
  {
    // Efface du compteur les échecs déjà constatés (ils ne sont PAS renvoyés)
    methode: 'POST',
    motif: 'envois/ignorer-echecs',
    admin: true,
    f: async ({ org }) => {
      const snap = await col('envois').where('statut', '==', 'echec').get();
      for (let i = 0; i < snap.docs.length; i += 400) {
        const lot = db().batch();
        snap.docs.slice(i, i + 400).forEach((d) => lot.update(d.ref, { statut: 'ignore' }));
        await lot.commit();
      }
      await journaliser(org.uid, 'effacement_echecs_envois', 'envois', { nombre: snap.size });
      return json({ ok: true, nombre: snap.size });
    },
  },
  {
    methode: 'DELETE',
    motif: 'envois/:cle',
    admin: true,
    f: async ({ p, org }) => {
      await oublierEnvoi(p[0]);
      await journaliser(org.uid, 'relance_envoi', `envois/${p[0]}`);
      return json({ ok: true });
    },
  },
  {
    // Sauvegarde complète des données (hors photos), à conserver en lieu sûr
    methode: 'GET',
    motif: 'sauvegarde',
    admin: true,
    f: async ({ org }) => {
      const contenu = await exporterDonnees();
      await journaliser(org.uid, 'sauvegarde', 'donnees');
      const date = new Date().toISOString().slice(0, 10);
      return new Response(JSON.stringify(contenu), {
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="sauvegarde-ana-donnees-${date}.json"`,
          'Cache-Control': 'no-store',
        },
      });
    },
  },
  {
    // Photos, par petits paquets : la page les assemble en un seul fichier
    methode: 'GET',
    motif: 'sauvegarde/photos',
    admin: true,
    f: async ({ url, org }) => {
      const apres = url.searchParams.get('apres');
      const r = await exporterPhotos(apres && /^[A-Za-z0-9_-]{1,100}$/.test(apres) ? apres : null);
      if (!apres) await journaliser(org.uid, 'sauvegarde', 'photos', { total: r.total });
      return json(r);
    },
  },
  {
    // Restauration d'un paquet de documents (la page découpe la sauvegarde en paquets)
    methode: 'POST',
    motif: 'restauration',
    admin: true,
    f: async (c) => {
      const d = await lireCorps(
        c,
        z.object({ collection: z.string().max(60), version: z.number().int().min(1).max(2), documents: z.array(z.unknown()).max(500), debut: z.boolean().default(false) }),
      );
      if (d.debut) await journaliser(c.org.uid, 'restauration', 'debut');
      return json({ ok: true, ecrits: await restaurerLot(d.collection, d.documents, d.version) });
    },
  },
];

function trouver(methode: string, segments: string[]): { route: Route; p: string[] } | null {
  for (const route of routes) {
    if (route.methode !== methode) continue;
    const motif = route.motif.split('/');
    if (motif.length !== segments.length) continue;
    const p: string[] = [];
    let ok = true;
    for (let i = 0; i < motif.length; i++) {
      if (motif[i].startsWith(':')) p.push(segments[i]);
      else if (motif[i] !== segments[i]) {
        ok = false;
        break;
      }
    }
    if (ok) return { route, p };
  }
  return null;
}

/* ---------- Connexion / déconnexion (sans session) ---------- */
async function connexion(req: Request): Promise<Response> {
  const r = z
    .object({ email: z.string().trim().toLowerCase().email().max(120), motDePasse: z.string().min(1).max(200) })
    .safeParse(await req.json().catch(() => null));
  if (!r.success) return json({ erreur: 'E-mail ou mot de passe manquant.' }, 400);
  if (!(await verifierLimite('connexion', ipClient(req), 10, 15))) {
    return json({ erreur: 'Trop de tentatives. Réessayez dans 15 minutes.' }, 429);
  }
  const { cookie, org } = await connecter(r.data.email, r.data.motDePasse);
  const rep = json({ prenom: org.prenom, role: org.role });
  rep.headers.append(
    'Set-Cookie',
    `${COOKIE_SESSION}=${encodeURIComponent(cookie)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${DUREE_SESSION_MS / 1000}`,
  );
  return rep;
}

function deconnexion(): Response {
  const rep = json({ ok: true });
  rep.headers.append('Set-Cookie', `${COOKIE_SESSION}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`);
  return rep;
}

async function motDePasseOublie(req: Request): Promise<Response> {
  const r = z.object({ email: z.string().trim().toLowerCase().email() }).safeParse(await req.json().catch(() => null));
  if (r.success && (await verifierLimite('mdp', ipClient(req), 5, 60))) {
    await envoyerLienMotDePasse(r.data.email).catch((e) => console.error('[mdp]', e));
  }
  // Même réponse dans tous les cas : on ne révèle pas si un compte existe
  return json({ ok: true });
}

/* ---------- Point d'entrée ---------- */
// Le chemin demandé est passé dans le paramètre "c" : /api/admin?c=sorties/abc/inscrits
async function traiter(req: Request) {
  const segments = (new URL(req.url).searchParams.get('c') ?? '')
    .split('/')
    .filter(Boolean)
    .map((s) => decodeURIComponent(s));
  const chemin = segments.join('/');
  try {
    verifierOrigine(req);
    if (req.method === 'POST' && chemin === 'connexion') return await connexion(req);
    if (req.method === 'POST' && chemin === 'deconnexion') return deconnexion();
    if (req.method === 'POST' && chemin === 'mot-de-passe-oublie') return await motDePasseOublie(req);

    const t = trouver(req.method, segments);
    if (!t) return json({ erreur: 'Adresse inconnue' }, 404);
    const org = await exigerOrganisateur(req, t.route.admin === true);
    if (org.role === 'membre' && !AUTORISE_MEMBRE.has(`${t.route.methode} ${t.route.motif}`)) {
      return json({ erreur: 'Action réservée aux organisateurs.' }, 403);
    }
    let corpsLu: unknown;
    let dejaLu = false;
    const corps = async () => {
      if (!dejaLu) {
        corpsLu = await req.json().catch(() => null);
        dejaLu = true;
      }
      return corpsLu;
    };
    return await t.route.f({ req, url: new URL(req.url), p: t.p, org, corps });
  } catch (e) {
    if (e instanceof ErreurAcces) return json({ erreur: e.message }, e.status);
    if (e instanceof ErreurDiscussion) return json({ erreur: e.message }, e.status);
    if (e instanceof ErreurSauvegarde) return json({ erreur: e.message }, 400);
    if (e instanceof ErreurSortie || e instanceof ErreurSuivi || e instanceof ErreurAnnulation || e instanceof ErreurPhoto || e instanceof ErreurEvaluation || e instanceof ErreurProjet) {
      return json({ erreur: e.message }, 400);
    }
    console.error(`[admin ${req.method} ${chemin}]`, e);
    return json({ erreur: 'Une erreur est survenue. Réessayez ; si le problème continue, consultez les journaux Vercel.' }, 500);
  }
}

export { traiter as GET, traiter as POST, traiter as PATCH, traiter as PUT, traiter as DELETE };
