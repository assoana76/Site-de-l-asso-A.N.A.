import { NextResponse } from 'next/server';
import { z } from 'zod';
import { repondreAvecJeton } from '@/lib/reunions';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const corps = await req.json();
    const d = z.object({
      token: z.string().regex(/^[a-f0-9]{64}$/),
      reponse: z.enum(['present', 'absent']),
    }).parse(corps);
    const resultat = await repondreAvecJeton(d.token, d.reponse);
    return NextResponse.json({ ok: true, ...resultat }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Impossible d’enregistrer votre réponse.';
    return NextResponse.json({ erreur: message }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
}
