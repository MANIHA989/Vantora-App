// Supabase client with the SECRET key. It bypasses row-level security.
// SERVER CODE ONLY: never import this file from a Client Component
// ('use client'), or the secret key would be sent to the browser.
// Used for payments, commissions, withdrawals and admin actions.
import { createClient as createSupabaseClient } from '@supabase/supabase-js';

export function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secret) {
    throw new Error('Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY in .env.local');
  }
  return createSupabaseClient(url, secret, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
