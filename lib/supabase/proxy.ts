// Refreshes the member's login session on every request and stores the new
// cookies. Called from /proxy.ts (Next.js 16's replacement for middleware.ts).
import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        },
      },
    },
  );

  // Do not add code between createServerClient and getUser(): it must run
  // first so an expired session is refreshed before anything reads it.
  const { data: { user } } = await supabase.auth.getUser();

  // Safety net: if Supabase sends an email link to a page that doesn't handle it
  // (for example the home page), pass it on to the right handler.
  const params = request.nextUrl.searchParams;
  if (!request.nextUrl.pathname.startsWith('/auth/') && (params.get('code') || params.get('token_hash'))) {
    const url = request.nextUrl.clone();
    url.pathname = params.get('type') === 'recovery' ? '/auth/reset' : '/auth/confirm';
    return NextResponse.redirect(url);
  }

  // Member and admin pages need a login (pages are added in week 2)
  const path = request.nextUrl.pathname;
  if (!user && (path.startsWith('/dashboard') || path.startsWith('/admin') || path.startsWith('/checkout'))) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.searchParams.set('next', path);
    return NextResponse.redirect(url);
  }

  // Remember a referral code from ?ref=CODE for 30 days
  const ref = request.nextUrl.searchParams.get('ref');
  if (ref && /^[A-Za-z0-9]{4,12}$/.test(ref)) {
    response.cookies.set('ref', ref.toUpperCase(), {
      maxAge: 60 * 60 * 24 * 30, path: '/', sameSite: 'lax', httpOnly: true,
    });
  }

  return response;
}
