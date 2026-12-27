import 'server-only';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from './firebase-admin';
import { COLLECTIONS, type Evaluation, type Inscription, type Sortie } from './modele';

/**
 * Statistiques simples pour la Vue d'ensemble (assemblée générale, demandes de subvention)
 * et « À faire » : sorties passées dont les présences n'ont pas été pointées.
 * Calculées à la demande sur les 12 derniers mois.
 */
const col = (nom: keyof typeof COLLECTIONS) => db().collection(COLLECTIONS[nom]);

const cleMois = (d: Date) =>
  new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit' }).format(d).slice(0, 7);

export async function statistiquesActivite() {
  const maintenant = new Date();
  const debut = new Date(maintenant.getFullYear() - 1, maintenant.getMonth() + 1, 1); // 12 mois, mois en cours compris
  const [sortiesSnap, insSnap, evalSnap] = await Promise.all([
    col('sorties').where('debut', '>=', Timestamp.fromDate(debut)).where('debut', '<=', Timestamp.fromDate(maintenant)).get(),
    col('inscriptions').get(),
    col('evaluations').get(),
  ]);
  const sorties = new Map<string, Sortie>(sortiesSnap.docs.map((d): [string, Sortie] => [d.id, d.data() as Sortie]));

  // Première présence de chaque participant (toutes années confondues) : pour compter les nouveaux
  const datesSortie = new Map<string, Date>();
  for (const d of sortiesSnap.docs) datesSortie.set(d.id, (d.data() as Sortie).debut.toDate());
  const premiere = new Map<string, number>();
  const inscriptions = insSnap.docs.map((d) => d.data() as Inscription);
  const autresSorties = new Set(inscriptions.filter((i) => i.presence === 'present' && !datesSortie.has(i.sortieId)).map((i) => i.sortieId));
  if (autresSorties.size) {
    const ids = [...autresSorties];
    for (let k = 0; k < ids.length; k += 100) {
      const refs = ids.slice(k, k + 100).map((id) => col('sorties').doc(id));
      for (const s of await db().getAll(...refs)) if (s.exists && s.data()) datesSortie.set(s.id, (s.data() as Sortie).debut.toDate());
    }
  }
  for (const i of inscriptions) {
    if (i.presence !== 'present') continue;
    const t = datesSortie.get(i.sortieId)?.getTime();
    if (t === undefined) continue;
    const p = premiere.get(i.participantId);
    if (p === undefined || t < p) premiere.set(i.participantId, t);
  }

  // Mois par mois
  const mois: { mois: string; sorties: number; presents: number; participants: number; nouveaux: number }[] = [];
  for (let k = 0; k < 12; k++) {
    const d = new Date(debut.getFullYear(), debut.getMonth() + k, 15);
    mois.push({ mois: cleMois(d), sorties: 0, presents: 0, participants: 0, nouveaux: 0 });
  }
  const parMois = new Map(mois.map((m) => [m.mois, { ...m, gens: new Set<string>(), neufs: new Set<string>() }]));
  for (const s of sorties.values()) {
    const m = parMois.get(cleMois(s.debut.toDate()));
    if (m) m.sorties++;
  }
  let pointes = 0;
  let presents = 0;
  const gensAn = new Set<string>();
  const nouveauxAn = new Set<string>();
  for (const i of inscriptions) {
    const s = sorties.get(i.sortieId);
    if (!s || i.statut !== 'confirmee' || !i.presence) continue;
    pointes++;
    if (i.presence !== 'present') continue;
    presents++;
    const m = parMois.get(cleMois(s.debut.toDate()));
    if (!m) continue;
    m.presents++;
    m.gens.add(i.participantId);
    gensAn.add(i.participantId);
    if (premiere.get(i.participantId) === s.debut.toDate().getTime()) {
      m.neufs.add(i.participantId);
      nouveauxAn.add(i.participantId);
    }
  }

  // Notes
  const notes = new Map<string, number[]>();
  for (const d of evalSnap.docs) {
    const e = d.data() as Evaluation;
    if (e.ecartee) continue;
    if (!sorties.has(e.sortieId) || !Number.isFinite(e.notes?.globale)) continue;
    notes.set(e.sortieId, [...(notes.get(e.sortieId) ?? []), e.notes.globale]);
  }
  const toutes = [...notes.values()].flat();
  const moyenne = (t: number[]) => Math.round((t.reduce((a, b) => a + b, 0) / t.length) * 10) / 10;
  const mieuxNotees = [...notes.entries()]
    .filter(([, t]) => t.length >= 3)
    .map(([id, t]) => ({ id, titre: sorties.get(id)!.titre, moyenne: moyenne(t), avis: t.length }))
    .sort((a, b) => b.moyenne - a.moyenne || b.avis - a.avis)
    .slice(0, 5);

  // À faire : sorties des 60 derniers jours avec des inscrits confirmés non pointés
  const limite = maintenant.getTime() - 60 * 24 * 3600 * 1000;
  const nonPointes = new Map<string, number>();
  for (const i of inscriptions) {
    const s = sorties.get(i.sortieId);
    if (!s || i.statut !== 'confirmee' || i.presence) continue;
    if (s.debut.toDate().getTime() < limite) continue;
    nonPointes.set(i.sortieId, (nonPointes.get(i.sortieId) ?? 0) + 1);
  }
  const aPointer = [...nonPointes.entries()]
    .map(([id, n]) => ({ id, titre: sorties.get(id)!.titre, debut: sorties.get(id)!.debut.toDate().toISOString(), nonPointes: n }))
    .sort((a, b) => b.debut.localeCompare(a.debut));

  return {
    totaux: {
      sorties: sorties.size,
      presences: presents,
      participants: gensAn.size,
      nouveaux: nouveauxAn.size,
      tauxPresence: pointes ? Math.round((presents / pointes) * 100) : null,
      noteMoyenne: toutes.length ? moyenne(toutes) : null,
      avis: toutes.length,
    },
    mois: [...parMois.values()].map(({ gens, neufs, ...m }) => ({ ...m, participants: gens.size, nouveaux: neufs.size })),
    mieuxNotees,
    aPointer,
  };
}
