import { NextResponse } from 'next/server';
import { annulerParJeton, ErreurAnnulation } from '@/lib/annulation';
import { ipClient, jetonValide, verifierLimite } from '@/lib/securite';

// POST /api/inscriptions/<jeton>/annuler : annulation depuis le lien personnel
export const dynamic = 'force-dynamic';

export async function POST(req: Request, { params }: { params: Promise<{ jeton: string }> }) {
  const { jeton } = await params;
  if (!jetonValide(jeton)) {
    return NextResponse.json({ erreur: 'Lien invalide' }, { status: 404 });
  }
  try {
    if (!(await verifierLimite('annulation', ipClient(req), 20, 60))) {
      return NextResponse.json({ erreur: 'Trop de tentatives. Réessayez plus tard.' }, { status: 429 });
    }
    const r = await annulerParJeton(jeton);
    return NextResponse.json(r);
  } catch (e) {
    if (e instanceof ErreurAnnulation) {
      return NextResponse.json({ erreur: e.message }, { status: e.code === 'introuvable' ? 404 : 409 });
    }
    console.error('[annulation]', e);
    return NextResponse.json(
      { erreur: "L'annulation n'a pas pu être enregistrée. Réessayez dans un instant ou écrivez à assoana76@gmail.com." },
      { status: 500 },
    );
  }
}
