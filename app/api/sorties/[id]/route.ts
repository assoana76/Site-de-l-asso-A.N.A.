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
    // Sortie passée : rien ne bouge, on peut la garder en cache quelques minutes (affichage instantané).
    // Sortie à venir : jamais de cache, le nombre de places doit rester exact.
    const cache = passee ? 'public, s-maxage=300, stale-while-revalidate=3600' : 'no-store';
    return NextResponse.json({ sortie, passee, avis }, { headers: { 'Cache-Control': cache } });
  } catch (e) {
    console.error('[sortie]', e);
    return NextResponse.json({ erreur: 'Impossible de charger la sortie' }, { status: 500 });
  }
}
