import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { executerTaches } from '@/lib/taches';

// GET /api/taches : tâches automatiques (rappels, questionnaires, purge…).
// Protégée par CRON_SECRET : appelée toutes les 15 min par cron-job.org avec l'en-tête
// "Authorization: Bearer <CRON_SECRET>" (Vercel Cron envoie aussi cet en-tête).
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function autorise(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return false;
  const recu = Buffer.from(req.headers.get('authorization') ?? '');
  const attendu = Buffer.from(`Bearer ${secret}`);
  return recu.length === attendu.length && timingSafeEqual(recu, attendu);
}

export async function GET(req: Request) {
  if (!autorise(req)) return NextResponse.json({ erreur: 'Non autorisé' }, { status: 401 });
  try {
    const bilan = await executerTaches();
    return NextResponse.json({ ok: true, ...bilan });
  } catch (e) {
    console.error('[taches]', e);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
