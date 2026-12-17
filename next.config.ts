import type { NextConfig } from 'next';

// The public website lives in /public as plain HTML (built in Phase 1).
// These rewrites give each page a clean address: /courses serves courses.html.
// /login and /signup are real app pages (app/(auth)).
const staticPages = [
  'courses', 'signals', 'free-lessons', 'lesson-1', 'lesson-2', 'lesson-3',
  'referral-plan', 'about', 'faq', 'contact', 'legal',
];

// Security headers (F-6). Scoped to what the app actually needs:
// - Supabase: browser + server both talk to it over https only - no
//   Realtime/websocket usage found anywhere in the app, so no wss:// is
//   needed. The production project origin is always included (hardcoded,
//   so it never depends on env vars being set correctly), and the
//   origin derived from NEXT_PUBLIC_SUPABASE_URL is added too whenever it
//   differs - this is what lets Preview deployments point at a different
//   (e.g. isolated test) Supabase project without the browser silently
//   blocking every client-side Supabase call as a CSP violation.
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
const PRODUCTION_SUPABASE_ORIGIN = 'https://diqotofdbxpjdnhwnrbx.supabase.co';

// Derive the configured Supabase origin from the env var actually used by
// lib/supabase/client.ts and lib/supabase/server.ts, so a Preview
// deployment pointed at a different Supabase project (e.g. the isolated
// test project) is allowed too. Falls back to just the production origin
// if the env var is missing or unparseable - never throws at build time.
function configuredSupabaseOrigin(): string | null {
  const raw = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

const supabaseConnectSrc = Array.from(
  new Set([PRODUCTION_SUPABASE_ORIGIN, configuredSupabaseOrigin()].filter(Boolean)),
).join(' ');

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  `connect-src 'self' ${supabaseConnectSrc} https://rpc.sepolia.org`,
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
