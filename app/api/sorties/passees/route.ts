import { NextResponse } from 'next/server';
import { notesParSortie } from '@/lib/evaluations';
import { listerSortiesPassees } from '@/lib/sorties';

// GET /api/sorties/passees : sorties déjà passées, avec leur note moyenne publique
// (jamais les commentaires, qui restent privés)
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const sorties = await listerSortiesPassees();
    const notes = sorties.length ? await notesParSortie(sorties.map((s) => s.id)) : {};
    return NextResponse.json(
      {
        sorties: sorties.map((s) => ({
          id: s.id,
          titre: s.titre,
          categorie: s.categorie,
          description: s.description,
          lieu: s.lieu,
          debut: s.debut,
          dateTexte: s.dateTexte,
          photoUrl: s.photoUrl,
          avis: notes[s.id] ?? { moyenne: null, nombre: 0 },
        })),
      },
      { headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=3600' } },
    );
  } catch (e) {
    console.error('[sorties passées]', e);
    return NextResponse.json({ sorties: [] });
  }
}
