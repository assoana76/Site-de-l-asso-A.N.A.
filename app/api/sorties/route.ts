import { NextResponse } from 'next/server';
import { listerSortiesAVenir } from '@/lib/sorties';

// GET /api/sorties : liste publique des sorties à venir, avec les places restantes
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const sorties = await listerSortiesAVenir();
    return NextResponse.json(
      { sorties },
      // Pas de cache : le nombre de places doit toujours être exact
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (e) {
    console.error('[sorties]', e);
    return NextResponse.json({ erreur: 'Impossible de charger les sorties' }, { status: 500 });
  }
}
