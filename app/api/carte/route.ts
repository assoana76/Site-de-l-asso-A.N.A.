import { NextResponse } from 'next/server';
import { LIEUX_DEFAUT, lireCarte, sortiesSurLaCarte } from '@/lib/carte';

// GET /api/carte : lieux de la carte « Les bons plans » et sorties passées placées sur la carte.
// Mis en cache 5 minutes.
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const [{ lieux }, sorties] = await Promise.all([lireCarte(), sortiesSurLaCarte()]);
    return NextResponse.json(
      {
        lieux,
        sorties: sorties
          .filter((s) => s.lat !== null && s.lng !== null)
          .map(({ id, titre, dateTexte, debut, lieu, lat, lng }) => ({ id, titre, dateTexte, debut, lieu, lat, lng })),
      },
      { headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=3600' } },
    );
  } catch (e) {
    console.error('[carte]', e);
    return NextResponse.json({ lieux: LIEUX_DEFAUT, sorties: [] });
  }
}
