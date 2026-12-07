import type { NextConfig } from 'next';

// The public website lives in /public as plain HTML (built in Phase 1).
// These rewrites give each page a clean address: /courses serves courses.html.
// /login and /signup are real app pages (app/(auth)).
const staticPages = [
  'courses', 'signals', 'free-lessons', 'lesson-1', 'lesson-2', 'lesson-3',
  'referral-plan', 'about', 'faq', 'contact', 'legal',
];

const nextConfig: NextConfig = {
  async rewrites() {
    return {
      beforeFiles: [
        { source: '/', destination: '/index.html' },
        ...staticPages.map((p) => ({ source: `/${p}`, destination: `/${p}.html` })),
      ],
    };
  },
};

export default nextConfig;
