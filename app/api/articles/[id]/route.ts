import { NextResponse } from 'next/server';
import { articlePublie } from '@/lib/articles';

// GET /api/articles/<id> : un article publié
export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const article = await articlePublie(id);
    if (!article) return NextResponse.json({ erreur: 'Article introuvable' }, { status: 404 });
    return NextResponse.json({ article }, { headers: { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=600' } });
  } catch (e) {
    console.error('[article]', e);
    return NextResponse.json({ erreur: "Impossible de charger l'article" }, { status: 500 });
  }
}
