import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { beginCheckout } from '@/lib/checkout';

const VALID_COURSE_SLUGS = new Set(['beginner', 'intermediate', 'advanced']);
const VALID_SIGNAL_SLUGS = new Set(['signals-monthly', 'signals-quarterly']);

// Plain-link entry point for "Buy" buttons on static pages, which don't know
// whether the visitor is logged in. Logged-out visitors are sent to sign up
// first, then land right back here to finish checkout.
// Usage: /checkout/start?package=beginner  OR  /checkout/start?signal_plan=signals-monthly
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const packageSlug = url.searchParams.get('package') || '';
  const signalSlug = url.searchParams.get('signal_plan') || '';

  const product = packageSlug ? 'course' : signalSlug ? 'signals' : null;
  const slug = packageSlug || signalSlug;

  if (!product || (product === 'course' && !VALID_COURSE_SLUGS.has(slug)) || (product === 'signals' && !VALID_SIGNAL_SLUGS.has(slug))) {
    return NextResponse.redirect(new URL('/courses', url.origin));
  }

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const queryKey = product === 'course' ? 'package' : 'signal_plan';
  const landingPage = product === 'course' ? '/courses' : '/signals';

  if (!user) {
    const next = `/checkout/start?${queryKey}=${slug}`;
    const dest = new URL('/signup', url.origin);
    dest.searchParams.set('next', next);
    dest.searchParams.set(queryKey, slug);
    return NextResponse.redirect(dest);
  }

  const result = await beginCheckout(user.id, product, slug);
  if ('error' in result) {
    const dest = new URL(landingPage, url.origin);
    dest.searchParams.set('error', result.error);
    return NextResponse.redirect(dest);
  }

  return NextResponse.redirect(new URL(`/checkout/${result.orderId}`, url.origin));
}
