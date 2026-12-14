import { NextResponse } from 'next/server';
import { notesParSortie } from '@/lib/evaluations';
import { lireSortiePublique } from '@/lib/sorties';

// GET /api/sorties/<identifiant> : une sortie publiée (à venir ou passée).
// Pour une sortie passée, la note moyenne publique est jointe.
export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const sortie = await lireSortiePublique(id);
    if (!sortie) {
      return NextResponse.json({ erreur: 'Sortie introuvable' }, { status: 404 });
    }
    const passee = new Date(sortie.debut).getTime() <= Date.now();
    const avis = passee ? (await notesParSortie([id]))[id] : null;
    return NextResponse.json({ sortie, passee, avis }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('[sortie]', e);
    return NextResponse.json({ erreur: 'Impossible de charger la sortie' }, { status: 500 });
  }
}
