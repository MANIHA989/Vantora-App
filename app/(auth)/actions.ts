'use server';

import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { checkRateLimit, clientIpFromHeaders } from '@/lib/rate-limit';

const SITE = process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000';

// Audit finding F-1: shared, serverless-safe rate limiting for the three
// pre-auth actions below. Keyed by action + normalized client IP only -
// never by email - so a response never varies based on whether a
// particular account exists, and the limiter itself can't be used to
// enumerate accounts. Every attempt counts against the limit, success or
// failure alike: this keeps the check a single atomic RPC call (no
// separate "did it fail" follow-up call that could itself be skipped or
// raced) and is the conservative default against credential stuffing and
// mass account creation. The trade-off is that a legitimate user who
// mistypes their password several times in a few minutes could be briefly
// throttled - the window (see limits below) is sized generously enough
// that this should be rare, and the limiter fails open on any error (see
// lib/rate-limit.ts), so it can never itself turn into an outage.
async function rateLimitOrBack(action: string, path: string, keep: Record<string, string>) {
  const supabase = await createClient();
  const ip = clientIpFromHeaders(await headers());
  let max = 10;
  let windowSeconds = 300;
  if (action === 'signup' || action === 'forgot_password') {
    max = 5;
    windowSeconds = 900;
  }
  const result = await checkRateLimit(supabase, `${action}:${ip}`, max, windowSeconds);
  if (!result.allowed) {
    const waitMin = Math.max(1, Math.ceil(result.retryAfterSeconds / 60));
    back(path, { ...keep, error: `Too many attempts. Please wait about ${waitMin} minute${waitMin === 1 ? '' : 's'} and try again.` });
  }
  return supabase;
}

// Only allow redirects to pages on this site
function safeNext(value: FormDataEntryValue | null): string {
  const v = typeof value === 'string' ? value : '';
  return v.startsWith('/') && !v.startsWith('//') ? v : '/dashboard';
}

function back(path: string, params: Record<string, string>): never {
  redirect(`${path}?${new URLSearchParams(params).toString()}`);
}

export async function login(formData: FormData) {
  const email = String(formData.get('email') || '').trim();
  const password = String(formData.get('password') || '');
  const next = safeNext(formData.get('next'));
  if (!email || !password) back('/login', { error: 'Enter your email and password.', next });

  const supabase = await rateLimitOrBack('login', '/login', { next });
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) {
    const msg = /confirm/i.test(error.message)
      ? 'Please confirm your email first. Check your inbox for the link.'
      : 'Wrong email or password.';
    back('/login', { error: msg, next });
  }
  redirect(next);
}

export async function signup(formData: FormData) {
  const fullName = String(formData.get('full_name') || '').trim();
  const email = String(formData.get('email') || '').trim();
  const password = String(formData.get('password') || '');
  const referral = String(formData.get('referral_code') || '').trim().toUpperCase();
  const agreed = formData.get('agree') === 'on';
  const next = safeNext(formData.get('next'));

  const keep = { name: fullName, email, ref: referral, next };
  if (!fullName || !email) back('/signup', { ...keep, error: 'Please enter your name and email.' });
  if (password.length < 8) back('/signup', { ...keep, error: 'Your password needs at least 8 characters.' });
  if (!agreed) back('/signup', { ...keep, error: 'Please confirm you are 18 or older and accept the terms.' });
  if (referral && !/^[A-Z0-9]{4,12}$/.test(referral)) back('/signup', { ...keep, error: 'That referral code looks wrong. Check it or leave it empty.' });

  const supabase = await rateLimitOrBack('signup', '/signup', keep);
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      // Read by the database trigger handle_new_user()
      data: { full_name: fullName, referral_code: referral },
      emailRedirectTo: `${SITE}/auth/confirm?next=${encodeURIComponent(next)}`,
    },
  });
  if (error) {
    const msg = /registered|exists/i.test(error.message)
      ? 'An account with this email already exists. Try logging in.'
      : (error.status === 429 || /rate limit/i.test(error.message))
        ? 'Too many sign-up emails were sent in the last hour. Please wait a while and try again.'
        : error.message;
    back('/signup', { ...keep, error: msg });
  }

  (await cookies()).delete('ref');
  // If email confirmation is turned off in Supabase, the member is logged in now
  if (data.session) redirect(next);
  back('/signup', { sent: email, next });
}

export async function forgotPassword(formData: FormData) {
  const email = String(formData.get('email') || '').trim();
  if (!email) back('/forgot-password', { error: 'Enter your email.' });
  const supabase = await rateLimitOrBack('forgot_password', '/forgot-password', {});
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${SITE}/auth/reset`,
  });
  if (error && (error.status === 429 || /rate limit/i.test(error.message))) {
    back('/forgot-password', { error: 'Too many emails were sent in the last hour. Please wait a while and try again.' });
  }
  // Same message whether or not the email exists, so accounts can't be guessed
  back('/forgot-password', { sent: '1' });
}

export async function resetPassword(formData: FormData) {
  const password = String(formData.get('password') || '');
  if (password.length < 8) back('/reset-password', { error: 'Use at least 8 characters.' });
  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ password });
  if (error) back('/reset-password', { error: 'The reset link has expired. Request a new one.' });
  redirect('/dashboard?msg=password');
}
