import { NextResponse } from 'next/server';
import { lireParametres } from '@/lib/parametres';
import { listerSortiesAVenir } from '@/lib/sorties';

// GET /api/sorties : liste publique des sorties à venir, avec les places restantes,
// et le texte de la case d'engagement à afficher dans le formulaire.
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const [sorties, p] = await Promise.all([listerSortiesAVenir(), lireParametres()]);
    return NextResponse.json(
      {
        sorties,
        modalites: {
          version: p.versionModalites,
          texte: p.texteModalites,
          delaiAnnulationHeures: p.delaiAnnulationHeures,
        },
      },
      // Pas de cache : le nombre de places doit toujours être exact
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (e) {
    console.error('[sorties]', e);
    return NextResponse.json({ erreur: 'Impossible de charger les sorties' }, { status: 500 });
  }
}
