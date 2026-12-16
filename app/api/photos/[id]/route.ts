import { lirePhoto } from '@/lib/photos';

// GET /api/photos/<id> : photo d'une sortie (mise en cache longtemps : une photo ne change jamais)
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const photo = await lirePhoto(id);
    if (!photo) return new Response('Introuvable', { status: 404 });
    return new Response(new Uint8Array(photo.donnees), {
      headers: {
        'Content-Type': photo.type,
        // s-maxage : Vercel garde la photo en cache, ce qui évite de relire Firestore à chaque visite
        'Cache-Control': 'public, max-age=31536000, s-maxage=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (e) {
    console.error('[photo]', e);
    return new Response('Erreur', { status: 500 });
  }
}
