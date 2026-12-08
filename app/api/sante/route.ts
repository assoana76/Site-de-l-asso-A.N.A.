import { NextResponse } from 'next/server';
import { lireParametres } from '@/lib/parametres';

// Page de contrôle : /api/sante
// Vérifie que le serveur Vercel arrive à lire la base Firestore.
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const p = await lireParametres();
    return NextResponse.json({
      ok: true,
      firestore: 'connecté',
      projet: process.env.FIREBASE_PROJECT_ID,
      delaiAnnulationHeures: p.delaiAnnulationHeures,
    });
  } catch (e) {
    // Le détail de l'erreur va dans les journaux Vercel, pas sur la page publique
    console.error('[sante]', e);
    return NextResponse.json(
      { ok: false, erreur: 'Connexion à Firestore impossible : voir Vercel > Logs' },
      { status: 500 },
    );
  }
}
