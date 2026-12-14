import { NextResponse } from 'next/server';
import { articlesPublies, RUBRIQUES, type Rubrique } from '@/lib/articles';

// GET /api/articles?rubrique=bons_plans|agglomeration : articles publiés d'une rubrique
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const rubrique = new URL(req.url).searchParams.get('rubrique') ?? '';
  if (!(rubrique in RUBRIQUES)) return NextResponse.json({ erreur: 'Rubrique inconnue' }, { status: 400 });
  try {
    const articles = await articlesPublies(rubrique as Rubrique);
    return NextResponse.json(
      { articles },
      { headers: { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=600' } },
    );
  } catch (e) {
    console.error('[articles]', e);
    return NextResponse.json({ articles: [] });
  }
}
