import { NextResponse } from 'next/server';
import { z } from 'zod';
import { enregistrerEvaluation, ErreurEvaluation, lireQuestionnaire } from '@/lib/evaluations';
import { ipClient, jetonValide, verifierLimite } from '@/lib/securite';

// GET  /api/evaluations/<jeton> : questions du questionnaire
// POST /api/evaluations/<jeton> : réponse (une seule fois)
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ jeton: string }> };
const etoile = z.number().int().min(1).max(5);

const schema = z.object({
  notes: z.object({ globale: etoile, conformiteAnnonce: etoile, organisation: etoile, ambiance: etoile, accueil: etoile }),
  recommandation: z.number().int().min(0).max(10),
  plusApprecie: z.string().trim().min(1).max(2000),
  aAmeliorer: z.string().trim().min(1).max(2000),
  facultatif: z.record(z.union([z.string().max(2000), z.number(), z.array(z.string().max(40)).max(10)])).default({}),
});

export async function GET(_req: Request, { params }: Params) {
  const { jeton } = await params;
  if (!jetonValide(jeton)) return NextResponse.json({ erreur: 'Lien invalide' }, { status: 404 });
  try {
    const q = await lireQuestionnaire(jeton);
    if (!q) return NextResponse.json({ erreur: 'Lien invalide' }, { status: 404 });
    return NextResponse.json(q, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('[evaluation]', e);
    return NextResponse.json({ erreur: 'Questionnaire indisponible' }, { status: 500 });
  }
}

export async function POST(req: Request, { params }: Params) {
  const { jeton } = await params;
  if (!jetonValide(jeton)) return NextResponse.json({ erreur: 'Lien invalide' }, { status: 404 });
  const parse = schema.safeParse(await req.json().catch(() => null));
  if (!parse.success) {
    return NextResponse.json({ erreur: 'Merci de répondre à toutes les questions obligatoires.' }, { status: 400 });
  }
  try {
    if (!(await verifierLimite('evaluation', ipClient(req), 20, 60))) {
      return NextResponse.json({ erreur: 'Trop de tentatives. Réessayez plus tard.' }, { status: 429 });
    }
    await enregistrerEvaluation(jeton, parse.data);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof ErreurEvaluation) return NextResponse.json({ erreur: e.message }, { status: 409 });
    console.error('[evaluation]', e);
    return NextResponse.json({ erreur: "Votre réponse n'a pas pu être enregistrée. Réessayez." }, { status: 500 });
  }
}
