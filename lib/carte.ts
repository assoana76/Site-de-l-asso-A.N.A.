import 'server-only';
import { createHash } from 'node:crypto';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { journaliser } from './journal';
import { COLLECTIONS } from './modele';
import { listerSortiesPassees } from './sorties';

/**
 * CARTE DE LA PAGE « LES BONS PLANS »
 *
 * Tout est rangé dans parametres/carte :
 *  - lieux     : lieux emblématiques, lieux pour associations et bons plans (modifiables
 *                dans l'onglet « Carte » de l'espace organisateurs) ;
 *  - positions : position sur la carte du lieu de chaque sortie passée, retrouvée
 *                automatiquement à partir du texte « lieu » de la sortie (service gratuit
 *                Nominatim d'OpenStreetMap), ou corrigée à la main par un organisateur.
 *
 * Toute sortie passée publiée apparaît donc sur la carte, quelle que soit son année.
 */

/** « emblematique » (liste fixe numérotée) ou l'identifiant d'une rubrique créée par les organisateurs */
export type TypeLieu = string;
export type RubriqueCarte = { id: string; nom: string; description: string; couleur: string };
export type LieuCarte = {
  type: TypeLieu;
  nom: string;
  description: string;
  adresse: string;
  lat: number;
  lng: number;
  jours: string; // bons plans : « Le jeudi soir », « Du lundi au vendredi midi »…
  lien: string; // site internet (facultatif)
};
export type PositionLieu = { texte: string; lat: number | null; lng: number | null; trouve: boolean; manuel: boolean; v?: number };
/** Version de la recherche : les lieux introuvables avec une ancienne version sont recherchés à nouveau */
const VERSION_RECHERCHE = 3;

export const MAX_LIEUX = 150;
export const MAX_RUBRIQUES = 10;
/** Couleurs proposées pour les rubriques (le violet et le vert sont pris par les lieux emblématiques et les sorties) */
export const COULEURS_RUBRIQUES = ['#c81f9e', '#e06d10', '#1f6fb8', '#0f8b8d', '#c0392b', '#b88a00', '#8d5a2b', '#4a5a7a'];
export const RUBRIQUES_DEFAUT: RubriqueCarte[] = [
  {
    id: 'bonplan',
    nom: 'Bons plans',
    description: 'Restaurants, bars, lieux qui proposent une offre certains jours (dégustation, formule…).',
    couleur: '#c81f9e',
  },
];

/** Zone de recherche : Rouen et son agglomération, au sens large */
const ZONE = { ouest: 0.7, est: 1.45, nord: 49.62, sud: 49.22 };
export const dansLaZone = (lat: number, lng: number) =>
  lat >= ZONE.sud && lat <= ZONE.nord && lng >= ZONE.ouest && lng <= ZONE.est;

const L = (nom: string, description: string, adresse: string, lat: number, lng: number): LieuCarte => ({
  type: 'emblematique',
  nom,
  description,
  adresse,
  lat,
  lng,
  jours: '',
  lien: '',
});

/** Liste d'origine, tant que les organisateurs ne l'ont pas modifiée */
export const LIEUX_DEFAUT: LieuCarte[] = [
  L('La cathédrale Notre-Dame', "Chef-d'œuvre gothique peint par Monet, avec la plus haute flèche de France.", 'Place de la Cathédrale, Rouen', 49.4402, 1.0951),
  L('Le Gros-Horloge', "L'horloge astronomique du XIVe siècle, que l'on peut visiter jusqu'au beffroi.", 'Rue du Gros-Horloge, Rouen', 49.4408, 1.0907),
  L('La place du Vieux-Marché', "Lieu du supplice de Jeanne d'Arc, avec son église moderne et ses maisons à colombages.", 'Place du Vieux-Marché, Rouen', 49.4426, 1.0879),
  L("L'aître Saint-Maclou", 'Ancien cimetière des pestiférés, cour à pans de bois ornés de sculptures macabres.', '186 rue Martainville, Rouen', 49.4405, 1.0997),
  L('Le Palais de justice', 'Le plus grand édifice gothique civil de France, ancien parlement de Normandie.', 'Rue aux Juifs, Rouen', 49.4429, 1.0921),
  L('Le musée des Beaux-Arts', "L'une des plus belles collections de France, gratuite pour tous.", 'Esplanade Marcel-Duchamp, Rouen', 49.4446, 1.0947),
  L("L'Historial Jeanne d'Arc", "Le procès de Jeanne d'Arc raconté dans l'ancien palais des archevêques.", '7 rue Saint-Romain, Rouen', 49.4398, 1.0960),
  L('Les quais de Seine', 'Promenade aménagée, aires de jeux, terrasses et animations sur les deux rives.', 'Quai de Boisguilbert, Rouen', 49.4378, 1.0838),
  L('La côte Sainte-Catherine', 'Le plus beau panorama sur Rouen et la Seine, accessible à pied.', 'Côte Sainte-Catherine, Rouen', 49.4362, 1.1125),
  L('Le Jardin des Plantes', 'Grand parc arboré rive gauche, avec ses serres et ses allées.', '114 ter avenue des Martyrs de la Résistance, Rouen', 49.4227, 1.0794),
  L('Le pont Gustave-Flaubert', "Le plus haut pont levant d'Europe, qui laisse passer les grands voiliers.", 'Pont Gustave-Flaubert, Rouen', 49.4446, 1.0636),
  L('La basilique de Bonsecours', 'Basilique néo-gothique et belvédère sur toute la vallée de la Seine.', 'Place de la Basilique, Bonsecours', 49.4283, 1.1306),
  L('La forêt Verte', 'Grande forêt domaniale au nord de Rouen, idéale pour les balades.', 'Forêt Verte, Houppeville', 49.4925, 1.0921),
  L('Le musée de la Corderie Vallois', 'Ancienne filature au bord de l’eau, avec ses machines en marche.', '185 route de Dieppe, Notre-Dame-de-Bondeville', 49.4755, 1.0482),
  L("L'abbaye Saint-Georges de Boscherville", 'Abbatiale romane et jardins monastiques, dans une boucle de la Seine.', '12 route de l’Abbaye, Saint-Martin-de-Boscherville', 49.4434, 0.9404),
];

const ref = () => db().collection(COLLECTIONS.parametres).doc('carte');

export function cleLieu(texte: string): string {
  const norme = texte.toLowerCase().normalize('NFC').replace(/\s+/g, ' ').trim();
  return createHash('sha1').update(norme).digest('hex').slice(0, 16);
}

function lireRubriques(d: Record<string, unknown>): RubriqueCarte[] {
  if (!Array.isArray(d.rubriques)) return RUBRIQUES_DEFAUT;
  return d.rubriques
    .filter((x: unknown): x is RubriqueCarte => !!x && typeof (x as RubriqueCarte).id === 'string' && typeof (x as RubriqueCarte).nom === 'string')
    .map((x) => ({
      id: x.id,
      nom: x.nom,
      description: typeof x.description === 'string' ? x.description : '',
      couleur: COULEURS_RUBRIQUES.includes(x.couleur) ? x.couleur : COULEURS_RUBRIQUES[0],
    }))
    .slice(0, MAX_RUBRIQUES);
}

function lireLieux(d: Record<string, unknown>, rubriques: RubriqueCarte[]): LieuCarte[] {
  if (!Array.isArray(d.lieux)) return LIEUX_DEFAUT;
  const types = new Set(['emblematique', ...rubriques.map((r) => r.id)]);
  return d.lieux
    .filter(
      (x: unknown): x is LieuCarte =>
        !!x && typeof (x as LieuCarte).nom === 'string' && Number.isFinite((x as LieuCarte).lat) && Number.isFinite((x as LieuCarte).lng),
    )
    .filter((x) => types.has(x.type)) // lieux d'une rubrique supprimée : plus affichés
    .map((x) => ({
      type: x.type,
      nom: x.nom,
      description: typeof x.description === 'string' ? x.description : '',
      adresse: typeof x.adresse === 'string' ? x.adresse : '',
      lat: x.lat,
      lng: x.lng,
      jours: typeof x.jours === 'string' ? x.jours : '',
      lien: typeof x.lien === 'string' ? x.lien : '',
    }))
    .slice(0, MAX_LIEUX);
}

function lirePositions(d: Record<string, unknown>): Record<string, PositionLieu> {
  const p = d.positions;
  return p && typeof p === 'object' ? (p as Record<string, PositionLieu>) : {};
}

export async function lireCarte() {
  const d = (await ref().get()).data() ?? {};
  const rubriques = lireRubriques(d);
  return { rubriques, lieux: lireLieux(d, rubriques), positions: lirePositions(d) };
}

export async function modifierLieux(rubriques: RubriqueCarte[], lieux: LieuCarte[], uid: string) {
  const types = new Set(['emblematique', ...rubriques.map((r) => r.id)]);
  const gardes = lieux.filter((l) => types.has(l.type));
  await ref().set({ rubriques, lieux: gardes, modifieLe: Timestamp.now(), modifiePar: uid }, { merge: true });
  await journaliser(uid, 'modification_carte', 'parametres/carte', { rubriques: rubriques.length, lieux: gardes.length });
}

/* ------------------------------------------------------------------ */
/* Recherche d'une adresse (Nominatim, OpenStreetMap)                  */
/* Règles d'usage : 1 demande par seconde au plus, un nom d'application */
/* identifiable, et garder les résultats en mémoire (positions).       */
/* ------------------------------------------------------------------ */
export type ResultatRecherche = { lat: number; lng: number; adresse: string } | null;

let derniereDemande = 0;
async function attendreTour() {
  const attente = derniereDemande + 1100 - Date.now();
  if (attente > 0) await new Promise((r) => setTimeout(r, attente));
  derniereDemande = Date.now();
}

async function demanderNominatim(q: string): Promise<ResultatRecherche> {
  await attendreTour();
  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('limit', '1');
  url.searchParams.set('countrycodes', 'fr');
  url.searchParams.set('accept-language', 'fr');
  url.searchParams.set('viewbox', `${ZONE.ouest},${ZONE.nord},${ZONE.est},${ZONE.sud}`);
  url.searchParams.set('bounded', '1');
  url.searchParams.set('q', q);
  const r = await fetch(url, {
    headers: { 'User-Agent': 'ANA-Accueil-des-Nouveaux-Arrivants/1.0 (https://www.asso-ana.fr; assoana76@gmail.com)' },
    signal: AbortSignal.timeout(8000),
    cache: 'no-store',
  });
  if (!r.ok) throw new Error(`Service de cartes indisponible (${r.status})`);
  const t = (await r.json()) as { lat: string; lon: string; display_name: string }[];
  if (!t.length) return null;
  const lat = Number(t[0].lat);
  const lng = Number(t[0].lon);
  return Number.isFinite(lat) && Number.isFinite(lng) && dansLaZone(lat, lng) ? { lat, lng, adresse: t[0].display_name } : null;
}

/**
 * Service officiel et gratuit de l'État (Géoplateforme de l'IGN, Base Adresse Nationale) :
 * fait pour les adresses françaises, utilisable depuis un serveur, 50 demandes/seconde au plus.
 */
async function demanderGeoplateforme(q: string, index: 'address' | 'poi' = 'address'): Promise<ResultatRecherche> {
  const url = new URL('https://data.geopf.fr/geocodage/search');
  url.searchParams.set('q', q.slice(0, 200));
  url.searchParams.set('index', index);
  url.searchParams.set('limit', '1');
  url.searchParams.set('lat', '49.4431');
  url.searchParams.set('lon', '1.0993');
  const r = await fetch(url, { signal: AbortSignal.timeout(8000), cache: 'no-store' });
  if (!r.ok) throw new Error(`Géoplateforme indisponible (${r.status})`);
  const j = (await r.json()) as { features?: { geometry?: { coordinates?: number[] }; properties?: { label?: string; score?: number } }[] };
  const f = j.features?.[0];
  const c = f?.geometry?.coordinates;
  if (!f || !c || c.length < 2) return null;
  const [lng, lat] = c;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !dansLaZone(lat, lng)) return null;
  if ((f.properties?.score ?? 0) < 0.35) return null;
  return { lat, lng, adresse: f.properties?.label || q };
}

/**
 * Texte « lieu » nettoyé pour la recherche :
 *  « Place de la Cathédrale, à Rouen »        → « Place de la Cathédrale, Rouen »
 *  « Devant le bar de l'O'Kallaghan's »        → « O'Kallaghan's »
 *  « Pont Flaubert – rive droite »             → « Pont Flaubert »
 *  « Devant la chapelle Saint-Julien, à Petit-Quevilly » → « chapelle Saint-Julien, Petit-Quevilly »
 */
const nettoyer = (t: string) =>
  t
    .replace(/\s+/g, ' ')
    .replace(/\s+[–—-]\s+(rive (droite|gauche)|entrée.*|côté.*|parking.*)$/i, '')
    .replace(/^(rendez-vous|rdv|départ|depart)\s*:?\s*/i, '')
    .replace(/^(devant|sous|sur|près de|pres de|à côté de|a cote de|en face de|au pied de|à l'entrée de|à l’entrée de)\s+/i, '')
    .replace(/^(le |la |les |l'|l’)?(bar|café|cafe|restaurant|brasserie|pub)\s+(de |du |des |d'|d’)?(l'|l’|la |le )?/i, '')
    .replace(/,\s*(à|a)\s+/gi, ', ')
    .replace(/\(([^)]*)\)/g, ' $1 ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Cherche une adresse : d'abord la Géoplateforme (adresses françaises), puis OpenStreetMap
 * (noms de lieux : parcs, monuments…), en précisant « Rouen » si besoin.
 */
export async function chercherAdresse(texte: string): Promise<ResultatRecherche> {
  const q = nettoyer(texte);
  if (!q) return null;
  let panne: unknown = null;
  const avecVille = /rouen|quevilly|sotteville|bonsecours|canteleu|darnétal|darnetal|déville|deville|maromme|bondeville|mont-saint-aignan|bois-guillaume|saint-étienne|oissel|elbeuf|boscherville|bihorel/i.test(q) ? q : `${q}, Rouen`;
  // Adresse précise (avec un numéro) : d'abord la Base Adresse ; nom de lieu : d'abord OpenStreetMap
  const essais: (() => Promise<ResultatRecherche>)[] = /^\d/.test(q)
    ? [() => demanderGeoplateforme(avecVille), () => demanderNominatim(avecVille)]
    : [() => demanderNominatim(avecVille), () => demanderGeoplateforme(avecVille, 'poi'), () => demanderGeoplateforme(avecVille)];
  for (const essai of essais) {
    try {
      const r = await essai();
      if (r) return r;
    } catch (e) {
      panne = e;
    }
  }
  if (panne) throw panne instanceof Error ? panne : new Error('Service de cartes indisponible');
  return null;
}

/** Position corrigée à la main pour le lieu d'une sortie (lat/lng null = « ne pas afficher ») */
export async function corrigerPosition(texte: string, lat: number | null, lng: number | null, uid: string) {
  const pos: PositionLieu = { texte, lat, lng, trouve: lat !== null, manuel: true };
  await ref().set({ positions: { [cleLieu(texte)]: pos } }, { merge: true });
  await journaliser(uid, 'position_carte', 'parametres/carte', { texte, lat, lng });
}

/** Revenir à la recherche automatique pour ce lieu */
export async function oublierPosition(texte: string) {
  await ref().set({ positions: { [cleLieu(texte)]: FieldValue.delete() } }, { merge: true });
}

/**
 * Place automatiquement les lieux des sorties passées qui ne le sont pas encore.
 * Appelé par les tâches automatiques (toutes les 15 minutes), quelques lieux à la fois.
 */
export async function placerSortiesManquantes(max = 4): Promise<{ places: number; erreur: string | null }> {
  const [sorties, { positions }] = await Promise.all([listerSortiesPassees(500), lireCarte()]);
  const aRefaire = (p: PositionLieu | undefined) => !p || (!p.trouve && !p.manuel && (p.v ?? 1) < VERSION_RECHERCHE);
  const aFaire = [...new Set(sorties.map((s) => s.lieu.trim()).filter(Boolean))].filter((t) => aRefaire(positions[cleLieu(t)])).slice(0, max);
  let n = 0;
  let erreur: string | null = null;
  for (const texte of aFaire) {
    try {
      const r = await chercherAdresse(texte);
      const pos: PositionLieu = { texte, lat: r?.lat ?? null, lng: r?.lng ?? null, trouve: !!r, manuel: false, v: VERSION_RECHERCHE };
      await ref().set({ positions: { [cleLieu(texte)]: pos } }, { merge: true });
      n++;
    } catch (e) {
      console.error('[carte] recherche impossible pour', texte, e);
      erreur = e instanceof Error ? e.message : 'Service de cartes indisponible';
      break; // service indisponible : on réessaiera au prochain passage
    }
  }
  return { places: n, erreur };
}

/** Sorties passées et leur position, pour la carte publique et l'espace organisateurs */
export async function sortiesSurLaCarte() {
  const [sorties, { positions }] = await Promise.all([listerSortiesPassees(500), lireCarte()]);
  return sorties.map((s) => {
    const p = positions[cleLieu(s.lieu.trim())];
    return {
      id: s.id,
      titre: s.titre,
      dateTexte: s.dateTexte,
      debut: s.debut,
      lieu: s.lieu,
      lat: p?.trouve ? p.lat : null,
      lng: p?.trouve ? p.lng : null,
      etat: !p || (!p.trouve && !p.manuel && (p.v ?? 1) < VERSION_RECHERCHE) ? 'en_attente' : p.trouve ? (p.manuel ? 'corrige' : 'trouve') : p.manuel ? 'masque' : 'introuvable',
    };
  });
}
