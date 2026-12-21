import type { MetadataRoute } from 'next';

// /robots.txt : ce que les moteurs de recherche peuvent explorer
const SITE = 'https://www.asso-ana.fr';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        // Espace organisateurs, API et pages personnelles : rien à indexer
        disallow: ['/organisateurs', '/organisateurs.html', '/api/', '/evaluation', '/hors-connexion'],
      },
    ],
    sitemap: `${SITE}/sitemap.xml`,
    host: SITE,
  };
}
