/** @type {import('next').NextConfig} */

// Pages publiques servies depuis le dossier public/ avec une adresse simple
const PAGES = ['organisateurs', 'evaluation', 'sortie', 'sorties-passees', 'agglomeration-rouen', 'bons-plans', 'article', 'mentions-legales', 'cgu', 'confidentialite', 'installer', 'presse', 'respect'];

const nextConfig = {
  async rewrites() {
    return {
      beforeFiles: [
        { source: '/', destination: '/index.html' },
        ...PAGES.map((p) => ({ source: `/${p}`, destination: `/${p}.html` })),
      ],
    };
  },
  // En-têtes de sécurité appliqués à tout le site
  // L'ancienne adresse Vercel renvoie vers le nom de domaine (évite les doublons dans Google)
  async redirects() {
    return [
      {
        source: '/:chemin*',
        has: [{ type: 'host', value: 'site-asso-ana.vercel.app' }],
        destination: 'https://www.asso-ana.fr/:chemin*',
        permanent: true,
      },
    ];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
          {
            key: 'Content-Security-Policy',
            value:
              "default-src 'self'; script-src 'self' 'unsafe-inline' https://unpkg.com; style-src 'self' 'unsafe-inline' https://unpkg.com; img-src 'self' data: blob: https:; connect-src 'self'; font-src 'self'; frame-src https://www.google.com https://maps.google.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
          },
        ],
      },
      ...['/organisateurs', '/organisateurs.html'].map((source) => ({
        source,
        headers: [
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
          { key: 'Cache-Control', value: 'no-store' },
        ],
      })),
      { source: '/sw.js', headers: [{ key: 'Cache-Control', value: 'no-cache' }] },
    ];
  },
};

export default nextConfig;
