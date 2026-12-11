import { NextResponse } from 'next/server';
import { lireParametres } from '@/lib/parametres';

// Page de contrôle : /api/sante
// Vérifie que le serveur arrive à lire Firestore et que les réglages sont en place.
// N'affiche jamais la valeur d'un secret, seulement s'il est présent.
export const dynamic = 'force-dynamic';

export async function GET() {
  const reglages = {
    lienPersonnel_JETON_SECRET: (process.env.JETON_SECRET?.length ?? 0) >= 32 ? 'ok' : 'MANQUANT',
    emails_BREVO_API_KEY: process.env.BREVO_API_KEY ? 'ok' : 'pas encore configuré',
    emails_EMAIL_EXPEDITEUR: process.env.EMAIL_EXPEDITEUR ? 'ok' : 'pas encore configuré',
    SITE_URL: process.env.SITE_URL || 'pas configuré (adresse Vercel utilisée)',
  };
  try {
    const p = await lireParametres();
    return NextResponse.json({
      ok: true,
      firestore: 'connecté',
      projet: process.env.FIREBASE_PROJECT_ID,
      delaiAnnulationHeures: p.delaiAnnulationHeures,
      reglages,
    });
  } catch (e) {
    console.error('[sante]', e);
    return NextResponse.json(
      { ok: false, erreur: 'Connexion à Firestore impossible : voir Vercel > Logs', reglages },
      { status: 500 },
    );
  }
}
