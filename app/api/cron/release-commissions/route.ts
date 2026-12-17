import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { logSystemEvent } from '@/lib/system-events';

// F-8: scheduled replacement for the old call to release_available_commissions()
// that used to live inside requireMember() (lib/auth.ts), firing on every
// member/admin page load. That call is now REMOVED from requireMember() -
// see lib/auth.ts - and this route is the only remaining caller.
//
// Protection: Vercel Cron sends `Authorization: Bearer <CRON_SECRET>`
// automatically on every scheduled invocation when a CRON_SECRET env var is
// configured for the project (Vercel's own documented mechanism - nothing
// bespoke here). This route rejects any request whose bearer token doesn't
// match process.env.CRON_SECRET, so a request without that exact header
// (e.g. a plain unauthenticated GET from outside Vercel's scheduler) is
// rejected before touching the database. This repo does not set or read
// CRON_SECRET anywhere else today - it must be added as a new Vercel
// project environment variable (name only; no value is set or known here)
// before this route can be scheduled. See the final report's "production
// readiness" section for the exact deployment steps this still needs.
//
// Idempotency / concurrency: unchanged from the original design.
// release_available_commissions() itself uses `for update skip locked`
// (migration 20261208_01_trading_ledger.sql), so even if Vercel Cron (or a
// manual retry) invokes this route twice concurrently, the second call's
// `for update skip locked` loop simply skips every row the first call has
// already locked - it cannot double-insert a ledger row for the same
// commission. That protection lives entirely in the database function and
// was NOT touched by this change.
export async function GET(request: NextRequest) {
  const expected = process.env.CRON_SECRET;
  const authHeader = request.headers.get('authorization');

  if (!expected) {
    // Fail closed: if the secret was never configured, refuse to run
    // rather than silently allowing any caller through.
    return NextResponse.json({ error: 'not configured' }, { status: 503 });
  }
  if (authHeader !== `Bearer ${expected}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const admin = createAdminClient();
  try {
    const { data, error } = await admin.rpc('release_available_commissions');
    if (error) throw error;

    const released = typeof data === 'number' ? data : 0;
    // console.log always lands in Vercel's own runtime logs, independent of
    // the system_events table (migration 20261214_16_system_events.sql is
    // not yet applied to production, so logSystemEvent() below is currently
    // a safe no-op). This line is the only thing that makes a successful
    // cron run observable today.
    console.log(`[cron:release-commissions] ok released=${released}`);
    if (released > 0) {
      await logSystemEvent(admin, 'background_job_success', 'Commission release cron ran', {
        context: { released_count: released },
      });
    }
    return NextResponse.json({ ok: true, released });
  } catch (err) {
    // Same reasoning as above: console.error is the only reliable failure
    // signal until system_events exists in production. logSystemEvent is
    // kept as-is (harmless no-op today, becomes real once F-9 lands).
    console.error('[cron:release-commissions] failed', err instanceof Error ? err.message : err);
    await logSystemEvent(admin, 'commission_release_failure', 'release_available_commissions() failed', {
      context: { error: err instanceof Error ? err.message : String(err) },
    });
    // Real failure signal now, instead of the old silent `catch {}`.
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
