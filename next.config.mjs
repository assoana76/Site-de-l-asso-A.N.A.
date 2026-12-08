/** @type {import('next').NextConfig} */
const nextConfig = {
  // Transition : tant que les nouvelles pages ne sont pas écrites (étape 7),
  // l'adresse "/" affiche l'ancienne page public/index.html.
  async rewrites() {
    return { beforeFiles: [{ source: '/', destination: '/index.html' }] };
  },
  // En-têtes de sécurité appliqués à tout le site
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
        ],
      },
    ];
  },
};

export default nextConfig;
