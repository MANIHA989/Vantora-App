import type { NextConfig } from 'next';

// The public website lives in /public as plain HTML (built in Phase 1).
// These rewrites give each page a clean address: /courses serves courses.html.
// /login and /signup are real app pages (app/(auth)).
const staticPages = [
  'courses', 'signals', 'free-lessons', 'lesson-1', 'lesson-2', 'lesson-3',
  'referral-plan', 'about', 'faq', 'contact', 'legal',
];

// Security headers (F-6). Scoped to what the app actually needs:
// - Supabase (https://diqotofdbxpjdnhwnrbx.supabase.co): browser + server
//   both talk to it over https only - no Realtime/websocket usage found
//   anywhere in the app, so no wss:// is needed.
// - Google Fonts (fonts.googleapis.com / fonts.gstatic.com): loaded in the
//   root layout.
// - NOWPayments: deliberately NOT included. Payment creation and status
//   checks are server-to-server only (lib/checkout.ts, lib/nowpayments.ts)
//   - the browser never talks to NOWPayments directly, so it has no
//     business being in any directive here.
// - Sepolia RPC (rpc.sepolia.org): the /dashboard/staking page is linked
//   from the dashboard nav (app/dashboard/layout.tsx) and is reachable in
//   production, and its ethers.js usage may issue reads directly rather
//   than exclusively through the injected wallet provider - included in
//   connect-src defensively.
// 'unsafe-inline' is required in BOTH script-src and style-src given the
// app's current architecture: Next.js App Router's own hydration/RSC
// bootstrap emits inline <script> tags with no nonce wiring (no
// middleware.ts exists to generate one), and the app uses inline
// style={{...}} JSX props extensively (e.g. app/checkout/[id]/page.tsx),
// which render as real inline style="..." attributes. Removing
// 'unsafe-inline' without first adding nonce middleware and refactoring
// those inline styles WILL break the app.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "connect-src 'self' https://diqotofdbxpjdnhwnrbx.supabase.co https://rpc.sepolia.org",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "form-action 'self'",
].join('; ');

const SECURITY_HEADERS = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
  // Conservative initial value: no `preload` - that is a separate,
  // effectively one-way decision requiring explicit approval.
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
  { key: 'Content-Security-Policy', value: CONTENT_SECURITY_POLICY },
];

const nextConfig: NextConfig = {
  async headers() {
    return [
      {
        source: '/:path*',
        headers: SECURITY_HEADERS,
      },
    ];
  },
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
