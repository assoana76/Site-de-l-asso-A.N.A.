import { NextResponse } from 'next/server';
import { projetsPublics } from '@/lib/projets';

// GET /api/projets : sorties en projet publiées (sans date), pour la rubrique « Bientôt à l'ANA »
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    return NextResponse.json(
      { projets: await projetsPublics() },
      { headers: { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=600' } },
    );
  } catch (e) {
    console.error('[projets]', e);
    return NextResponse.json({ projets: [] });
  }
}
