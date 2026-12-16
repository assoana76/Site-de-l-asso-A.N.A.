import { NextResponse } from 'next/server';
import { ErreurDiscussion, lireDiscussion, publierParticipant, supprimerParAuteur } from '@/lib/discussions';
import { ipClient, jetonValide, verifierLimite } from '@/lib/securite';

// Discussion d'une sortie, côté participant (accès par le lien personnel).
//   GET    /api/discussions/<jeton>           : lire les messages
//   POST   /api/discussions/<jeton>  {texte}  : écrire un message
//   DELETE /api/discussions/<jeton>?id=<msg>  : retirer un de ses messages
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ jeton: string }> };

function erreur(e: unknown) {
  if (e instanceof ErreurDiscussion) return NextResponse.json({ erreur: e.message }, { status: e.status });
  console.error('[discussion]', e);
  return NextResponse.json({ erreur: 'Une erreur est survenue. Réessayez dans un instant.' }, { status: 500 });
}

async function jetonDe(ctx: Ctx) {
  const { jeton } = await ctx.params;
  if (!jetonValide(jeton)) throw new ErreurDiscussion('Lien invalide.', 404);
  return jeton;
}

export async function GET(_req: Request, ctx: Ctx) {
  try {
    return NextResponse.json(await lireDiscussion(await jetonDe(ctx)), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return erreur(e);
  }
}

export async function POST(req: Request, ctx: Ctx) {
  try {
    const jeton = await jetonDe(ctx);
    if (!(await verifierLimite('discussion', ipClient(req), 30, 60))) {
      return NextResponse.json({ erreur: 'Trop de messages envoyés. Réessayez un peu plus tard.' }, { status: 429 });
    }
    const corps = (await req.json().catch(() => ({}))) as { texte?: unknown };
    await publierParticipant(jeton, String(corps.texte ?? ''));
    return NextResponse.json({ ok: true }, { status: 201 });
  } catch (e) {
    return erreur(e);
  }
}

export async function DELETE(req: Request, ctx: Ctx) {
  try {
    const jeton = await jetonDe(ctx);
    const id = new URL(req.url).searchParams.get('id') ?? '';
    if (!/^[A-Za-z0-9]{10,40}$/.test(id)) throw new ErreurDiscussion('Message introuvable.', 404);
    await supprimerParAuteur(jeton, id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return erreur(e);
  }
}
