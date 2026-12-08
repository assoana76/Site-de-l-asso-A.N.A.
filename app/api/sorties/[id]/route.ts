import { NextResponse } from 'next/server';
import { lireSortiePublique } from '@/lib/sorties';

// GET /api/sorties/<identifiant> : une sortie publiée
export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const sortie = await lireSortiePublique(id);
    if (!sortie) {
      return NextResponse.json({ erreur: 'Sortie introuvable' }, { status: 404 });
    }
    return NextResponse.json({ sortie }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('[sortie]', e);
    return NextResponse.json({ erreur: 'Impossible de charger la sortie' }, { status: 500 });
  }
}
