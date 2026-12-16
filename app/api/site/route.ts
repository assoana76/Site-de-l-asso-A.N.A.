import { NextResponse } from 'next/server';
import { lireReglagesSite, SITE_DEFAUT } from '@/lib/site';

// GET /api/site : réglages visuels publics (photo d'accueil). Mis en cache 1 minute.
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    return NextResponse.json(await lireReglagesSite(), {
      headers: { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=600' },
    });
  } catch (e) {
    console.error('[site]', e);
    return NextResponse.json(SITE_DEFAUT);
  }
}
