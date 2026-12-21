import type { MetadataRoute } from 'next';
import { listerSortiesAVenir, listerSortiesPassees } from '@/lib/sorties';
import { articlesPublies } from '@/lib/articles';

// /sitemap.xml : la liste des pages à faire connaître à Google, mise à jour toutes les heures
export const revalidate = 3600;
const SITE = 'https://www.asso-ana.fr';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const maintenant = new Date();
  const fixes: MetadataRoute.Sitemap = [
    { url: `${SITE}/`, lastModified: maintenant, changeFrequency: 'daily', priority: 1 },
    { url: `${SITE}/sorties-passees`, changeFrequency: 'weekly', priority: 0.7 },
    { url: `${SITE}/agglomeration-rouen`, changeFrequency: 'monthly', priority: 0.7 },
    { url: `${SITE}/bons-plans`, changeFrequency: 'weekly', priority: 0.7 },
    { url: `${SITE}/presse`, changeFrequency: 'monthly', priority: 0.6 },
    { url: `${SITE}/respect`, changeFrequency: 'yearly', priority: 0.5 },
    { url: `${SITE}/mentions-legales`, changeFrequency: 'yearly', priority: 0.2 },
    { url: `${SITE}/confidentialite`, changeFrequency: 'yearly', priority: 0.2 },
    { url: `${SITE}/cgu`, changeFrequency: 'yearly', priority: 0.2 },
  ];
  // En cas de souci avec la base, on publie au moins les pages fixes
  const sur = async <T,>(f: () => Promise<T>, defaut: T) => {
    try {
      return await f();
    } catch (e) {
      console.error('[sitemap]', e);
      return defaut;
    }
  };
  const [aVenir, passees, agglo, bons] = await Promise.all([
    sur(() => listerSortiesAVenir(), []),
    sur(() => listerSortiesPassees(), []),
    sur(() => articlesPublies('agglomeration'), []),
    sur(() => articlesPublies('bons_plans'), []),
  ]);
  const sorties: MetadataRoute.Sitemap = [...aVenir, ...passees].map((s) => ({
    url: `${SITE}/sortie?id=${encodeURIComponent(s.id)}`,
    changeFrequency: 'weekly',
    priority: aVenir.includes(s) ? 0.8 : 0.4,
  }));
  const articles: MetadataRoute.Sitemap = [...agglo, ...bons].map((a) => ({
    url: `${SITE}/article?id=${encodeURIComponent(a.id)}`,
    changeFrequency: 'monthly',
    priority: 0.5,
  }));
  return [...fixes, ...sorties, ...articles];
}
