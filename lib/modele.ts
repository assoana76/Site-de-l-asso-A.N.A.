import type { Timestamp } from 'firebase-admin/firestore';

/**
 * MODÈLE DE DONNÉES DU SITE A.N.A.
 * Chaque type correspond à une collection Firestore.
 * Les dates sont des Timestamp Firestore (stockées en UTC, affichées à l'heure de Paris).
 */

export const COLLECTIONS = {
  sorties: 'sorties',
  participants: 'participants',
  inscriptions: 'inscriptions',
  evaluations: 'evaluations',
  organisateurs: 'organisateurs',
  commentairesInternes: 'commentairesInternes',
  idees: 'idees', // sous-collection : idees/{id}/commentaires
  decisionsListeRouge: 'decisionsListeRouge',
  modelesMessages: 'modelesMessages',
  envois: 'envois',
  journalAudit: 'journalAudit',
  parametres: 'parametres',
  limites: 'limites', // compteurs anti-robots par adresse IP (anonymisée)
  photos: 'photos', // photos des sorties (stockées dans Firestore, servies par /api/photos/<id>)
  discussions: 'discussions', // messages échangés dans la discussion de chaque sortie
  articles: 'articles', // articles des rubriques « L'agglomération de Rouen » et « Les bons plans »
  reunions: 'reunions', // réunions d'équipe
  reunionsInvites: 'reunionsInvites', // convocations et réponses par utilisateur
} as const;

/* ------------------------------------------------------------------ */
/* Sorties : sorties/{id}                                              */
/* ------------------------------------------------------------------ */
export type Sortie = {
  titre: string;
  categorie: string;
  description: string;
  lieu: string;
  debut: Timestamp; // date et heure de début
  photoUrl: string | null;
  album: string[]; // photos prises pendant la sortie, affichées sur sa page (dans l'ordre)
  consignes: string; // rappelées dans l'e-mail de la veille (point de rendez-vous, tenue…)
  prix: string | null; // texte affiché, ex. "Gratuit" ou "8 €" (pas de paiement en ligne)
  places: number; // nombre maximal de participants
  attenteMax: number; // capacité de la liste d'attente
  publiee: boolean;
  // Compteurs tenus à jour par le serveur, dans des transactions
  nbConfirmes: number;
  nbAttente: number;
  dernierRangAttente: number; // pour numéroter la liste d'attente sans trou ni doublon
  questionsFacultatives: string[]; // identifiants des questions 9 à 15 retenues
  creeLe: Timestamp;
  modifieLe: Timestamp;
};

/* ------------------------------------------------------------------ */
/* Participants : participants/{email normalisé}                       */
/* L'identifiant du document EST l'e-mail en minuscules : c'est ce     */
/* qui garantit un seul dossier par personne et rattache l'historique. */
/* ------------------------------------------------------------------ */
export type Participant = {
  email: string;
  prenom: string;
  nom: string;
  telephone: string; // format international, ex. +33612345678
  absencesNonPrevenues: number; // recalculé à chaque pointage
  listeRouge: boolean; // true à partir du seuil (4) : alerte, jamais une suspension
  listeRougeDepuis: Timestamp | null;
  suspenduJusquau: Timestamp | null; // uniquement par décision manuelle d'un organisateur
  derniereActivite: Timestamp; // sert à la purge RGPD
  creeLe: Timestamp;
};

/* ------------------------------------------------------------------ */
/* Inscriptions : inscriptions/{id}                                    */
/* ------------------------------------------------------------------ */
export type StatutInscription = 'confirmee' | 'attente' | 'annulee';
export type Presence = 'present' | 'absent_prevenu' | 'absent_non_prevenu';

export type Inscription = {
  sortieId: string;
  participantId: string; // = e-mail normalisé
  statut: StatutInscription;
  rangAttente: number | null; // seulement si statut = 'attente'
  // Lien personnel : on ne stocke que l'empreinte (SHA-256) du jeton.
  // Même quelqu'un qui lirait la base ne pourrait pas annuler à la place du participant.
  jetonHash: string;
  // Preuve de la case d'engagement (cahier des charges §3.3)
  acceptation: { versionTexte: string; accepteLe: Timestamp };
  creeLe: Timestamp;
  promueLe: Timestamp | null; // passage de la liste d'attente à confirmée
  annuleeLe: Timestamp | null;
  annuleePar: 'participant' | 'organisateur' | null;
  presence: Presence | null;
  pointeLe: Timestamp | null;
  pointePar: string | null; // uid de l'organisateur
  jetonEvaluationHash: string | null; // lien unique du questionnaire
  evaluee: boolean;
};

/* ------------------------------------------------------------------ */
/* Évaluations : evaluations/{inscriptionId} (une seule par inscription) */
/* ------------------------------------------------------------------ */
export type Evaluation = {
  sortieId: string;
  notes: {
    globale: number; // 1 à 5
    conformiteAnnonce: number;
    organisation: number;
    ambiance: number;
    accueil: number;
    qualitePrix?: number;
  };
  recommandation: number; // 0 à 10
  plusApprecie: string; // privé
  aAmeliorer: string; // privé
  facultatif: Record<string, string | number | string[]>; // questions 10 à 15
  creeLe: Timestamp;
  /** Avis écarté par un organisateur (avis malveillant, hors sujet…) : il ne compte plus dans les notes */
  ecartee?: { le: Timestamp; par: string; motif: string } | null;
};

/* ------------------------------------------------------------------ */
/* Organisateurs : organisateurs/{uid Firebase Auth}                   */
/* ------------------------------------------------------------------ */
/** admin : tout ; organisateur : tout sauf les réglages et comptes ; membre (membre actif) : organisation des sorties uniquement */
export type Role = 'admin' | 'organisateur' | 'membre';
export type Organisateur = {
  prenom: string;
  fonction: string;
  email: string;
  role: Role;
  actif: boolean; // false = accès révoqué
  creeLe: Timestamp;
};

/* ------------------------------------------------------------------ */
/* Suivi interne (organisateurs uniquement)                            */
/* ------------------------------------------------------------------ */
export type CommentaireInterne = {
  participantId: string;
  sortieId: string;
  texte: string; // factuel
  auteurUid: string;
  creeLe: Timestamp;
};

export type DecisionListeRouge = {
  participantId: string;
  decision: 'maintien' | 'avertissement' | 'suspension' | 'levee';
  motif: string; // obligatoire
  suspensionJusquau: Timestamp | null;
  auteurUid: string;
  creeLe: Timestamp;
};

export type EtatIdee = 'nouvelle' | 'a_etudier' | 'retenue' | 'realisee' | 'refusee';
export type Idee = {
  titre: string;
  description: string;
  categorie: string;
  etat: EtatIdee;
  sortieId: string | null;
  auteurUid: string;
  creeLe: Timestamp;
};
export type CommentaireIdee = { texte: string; auteurUid: string; creeLe: Timestamp };

/* ------------------------------------------------------------------ */
/* Messages et journaux                                                */
/* ------------------------------------------------------------------ */
export type CleModele =
  | 'confirmation'
  | 'attente'
  | 'promotion'
  | 'annulation'
  | 'rappel_veille'
  | 'rappel_h1'
  | 'sms_absent'
  | 'questionnaire'
  | 'autres_sorties'
  | 'sms_rappel_veille'
  | 'sms_rappel_h1';

export type ModeleMessage = {
  canal: 'email' | 'sms';
  sujet: string | null; // e-mails uniquement
  corps: string; // avec variables {prenom}, {titre}, {date}, {lieu}, {lien}
  modifieLe: Timestamp;
  modifiePar: string;
};

/** envois/{clé unique} : la clé (ex. "rappel_veille:<inscriptionId>") empêche tout doublon */
export type Envoi = {
  type: CleModele;
  canal: 'email' | 'sms';
  inscriptionId: string;
  destinataire: string;
  statut: 'en_cours' | 'envoye' | 'echec' | 'ignore'; // ignore = échec ancien, effacé du compteur
  erreur: string | null;
  creeLe: Timestamp;
};

/** journalAudit/{id} : actions sensibles (pointage, commentaire, décision, export…) */
export type EntreeAudit = {
  action: string;
  auteurUid: string;
  cible: string; // ex. "inscriptions/abc"
  details: Record<string, unknown>;
  creeLe: Timestamp;
};

/* ------------------------------------------------------------------ */
/* Paramètres : parametres/general                                     */
/* ------------------------------------------------------------------ */
export type ModePromotionTardive =
  | 'automatique' // la promotion continue jusqu'au début de la sortie
  | 'arret_h4' // plus de promotion à moins de 4 h du début
  | 'manuel'; // les organisateurs choisissent qui reçoit la place

export type Parametres = {
  delaiAnnulationHeures: number;
  modePromotionTardive: ModePromotionTardive;
  seuilAlerteAbsences: number;
  seuilListeRouge: number;
  placesParDefaut: number;
  attenteParDefaut: number;
  versionModalites: string; // version du texte de la case d'engagement
  texteModalites: string;
  conservationMois: number; // suppression des participants sans activité depuis ce délai
  envoyerAutresSorties: boolean; // proposer d'autres sorties aux personnes restées en attente
  smsActifs: boolean; // n'envoie des SMS que si un prestataire est configuré ET ce réglage activé
  afficherTelephones: boolean; // false : les numéros ne sont jamais envoyés à l'espace organisateurs
  delaiQuestionnaireHeures: number; // délai entre le début de la sortie et l'envoi du questionnaire
};

export const PARAMETRES_DEFAUT: Parametres = {
  delaiAnnulationHeures: 4,
  modePromotionTardive: 'automatique', // à confirmer après les tests (étape 9)
  seuilAlerteAbsences: 3,
  seuilListeRouge: 4,
  placesParDefaut: 20,
  attenteParDefaut: 5,
  versionModalites: 'v1',
  texteModalites:
    "Je confirme avoir pris connaissance des modalités de participation et m'engage à honorer mon inscription ou à annuler dans les délais prévus.",
  conservationMois: 36,
  envoyerAutresSorties: true,
  smsActifs: false,
  afficherTelephones: false,
  delaiQuestionnaireHeures: 3,
};
