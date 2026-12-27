import { NextResponse, after } from 'next/server';
import { LIEUX_DEFAUT, RUBRIQUES_DEFAUT, lireCarte, placerSortiesManquantes, sortiesSurLaCarte } from '@/lib/carte';

// GET /api/carte : lieux de la carte « Les bons plans » et sorties passées placées sur la carte.
// Mis en cache 5 minutes (1 minute tant que des sorties restent à placer).
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET() {
  try {
    const [{ rubriques, lieux }, sorties] = await Promise.all([lireCarte(), sortiesSurLaCarte()]);
    const enAttente = sorties.some((s) => s.etat === 'en_attente');
    // Des sorties ne sont pas encore placées : on cherche leur position juste après la réponse,
    // sans attendre les tâches automatiques
    if (enAttente) after(() => placerSortiesManquantes(6).catch((e) => console.error('[carte] placement', e)));
    return NextResponse.json(
      {
        rubriques,
        lieux,
        sorties: sorties
          .filter((s) => s.lat !== null && s.lng !== null)
          .map(({ id, titre, dateTexte, debut, lieu, lat, lng }) => ({ id, titre, dateTexte, debut, lieu, lat, lng })),
      },
      { headers: { 'Cache-Control': `public, s-maxage=${enAttente ? 60 : 300}, stale-while-revalidate=600` } },
    );
  } catch (e) {
    console.error('[carte]', e);
    return NextResponse.json({ rubriques: RUBRIQUES_DEFAUT, lieux: LIEUX_DEFAUT, sorties: [] });
  }
}
