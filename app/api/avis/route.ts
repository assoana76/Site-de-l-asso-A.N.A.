import { NextResponse } from 'next/server';
import { notesPubliques } from '@/lib/evaluations';

// GET /api/avis : notes moyennes publiques (jamais les commentaires, qui restent privés)
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    return NextResponse.json(await notesPubliques(), {
      headers: { 'Cache-Control': 'public, s-maxage=600, stale-while-revalidate=3600' },
    });
  } catch (e) {
    console.error('[avis]', e);
    return NextResponse.json({ moyenne: null, nombre: 0, sorties: [] });
  }
}
