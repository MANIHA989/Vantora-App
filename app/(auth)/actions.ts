'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';

const SITE = process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000';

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

  const supabase = await createClient();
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

  const supabase = await createClient();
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
  const supabase = await createClient();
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
