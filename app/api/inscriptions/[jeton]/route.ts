import { NextResponse } from 'next/server';
import { lireParJeton } from '@/lib/inscriptions';
import { jetonValide } from '@/lib/securite';

// GET /api/inscriptions/<jeton> : retrouver son inscription grâce au lien personnel.
// Ne renvoie ni l'e-mail ni le téléphone.
export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: { params: Promise<{ jeton: string }> }) {
  const { jeton } = await params;
  if (!jetonValide(jeton)) {
    return NextResponse.json({ erreur: 'Lien invalide' }, { status: 404 });
  }
  try {
    const inscription = await lireParJeton(jeton);
    if (!inscription) {
      return NextResponse.json({ erreur: 'Inscription introuvable' }, { status: 404 });
    }
    return NextResponse.json({ inscription }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('[lecture inscription]', e);
    return NextResponse.json({ erreur: "Impossible de charger l'inscription" }, { status: 500 });
  }
}
