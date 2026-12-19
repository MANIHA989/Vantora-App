# Commission-Release Scheduler — Investigation & Test Report (2026-12-18)

## 1. Cron configuration (`vercel.json`)

```json
{
  "crons": [{ "path": "/api/cron/release-commissions", "schedule": "0 3 * * *" }]
}
```

One cron, `0 3 * * *` (03:00 UTC daily). This project is on Vercel's **Hobby
plan** (confirmed via deployment history — an earlier deploy with an hourly
schedule, `0 * * * *`, was rejected outright with *"Hobby accounts are
limited to daily cron jobs"*, and a later commit changed it to the current
once-daily schedule, which deployed successfully). The schedule as committed
is valid and Hobby-plan compliant. No misconfiguration here.

## 2. How the endpoint authenticates cron requests

`app/api/cron/release-commissions/route.ts`, `GET` handler:

```ts
const expected = process.env.CRON_SECRET;
const authHeader = request.headers.get('authorization');

if (!expected) {
  return NextResponse.json({ error: 'not configured' }, { status: 503 });
}
if (authHeader !== `Bearer ${expected}`) {
  return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
}
```

This is exactly Vercel's own documented mechanism: when a project has a
`CRON_SECRET` environment variable configured, Vercel's scheduler
automatically sends `Authorization: Bearer <CRON_SECRET>` on every
invocation it makes — nothing bespoke in this app. The route:

- **Fails closed** (503) if `CRON_SECRET` is unset — **this is the exact
  503 you're seeing today**, confirmed: `CRON_SECRET` does not exist as an
  environment variable on this Vercel project at all, for either
  Production or Preview (checked via the Vercel API, name-only — no value
  was read, requested, or displayed).
- Requires an **exact** match of `Bearer <secret>` — case-sensitive, no
  trimming, no bare-token fallback (verified by test, below).
- Only after that gate does it instantiate the Supabase admin (service-role)
  client and call `release_available_commissions()`.

## 3. Scheduled job configuration and other blockers

- The cron path (`/api/cron/release-commissions`) matches the route file
  exactly, and Vercel Cron calls with `GET` by default, which matches the
  route's exported handler. No path/method mismatch.
- `vercel.json`'s schedule is valid for Hobby and already deployed as part
  of the current Production build (confirmed in deployment history).
- **The only blocker found is the missing `CRON_SECRET` env var.** Once
  it's set for Production (and the preview branch, if you want this
  branch's own scheduled runs — see §6), the 503 goes away on its own;
  no code change is needed.
- One unrelated nuance for *manual* verification: this project has **SSO
  (team) deployment protection** enabled for all deployments except
  custom domains, and the site's own `NEXT_PUBLIC_SITE_URL` points at a
  `*.vercel.app` URL, not a custom domain. That means a plain `curl` from
  outside Vercel against the production URL would likely hit the SSO wall
  before it even reaches this route. This does **not** affect Vercel's own
  Cron scheduler (Vercel's cron invocations are authenticated internally
  and bypass deployment protection automatically — this is documented
  Vercel behavior, not something this app controls), but it does affect
  how *you'd* manually re-test the endpoint from a terminal. See §7 for
  the two ways to verify that don't require fighting the SSO wall.
- **Stale code comments, found and worth knowing about, not a functional
  bug:** both `route.ts` and `lib/system-events.ts` contain comments
  stating that `system_events` (migration `20261214_16_system_events.sql`)
  "is NOT yet applied to production" and that `logSystemEvent()` is
  therefore "a safe no-op". I checked Production directly: **this is no
  longer true** — `public.system_events` and `public.log_system_event()`
  both exist in Production now (presumably applied in an intervening
  session). This is actually good news: a cron failure today **would**
  already be recorded in `system_events`, not just in Vercel's own runtime
  logs as the comments imply. The comments are just out of date and could
  mislead a future reader; worth a follow-up doc/comment cleanup at some
  point, but out of scope for this task and not touched here.
- **Minor, unrelated observation:** `log_system_event()`'s EXECUTE grant
  currently includes `anon` and `authenticated`, not just `service_role`.
  It's `SECURITY DEFINER` and only inserts rows, so the exposure is log
  spam/forged event noise at most, not data corruption — but it's broader
  than it needs to be for a function this cron route only ever calls via
  the service-role admin client. Noted for awareness; not part of this
  task's scope and not changed.

## 4. `release_available_commissions()` — safeguards review

The function's real, current body (read directly from Production; **it is
not captured in any committed migration file** — a 13th untracked function
beyond the 12 already captured in the 2026-12-18 foundational-baseline
work, found incidentally while investigating this task. Flagging per your
instruction to raise concrete new issues; not fixed here since it's outside
this task's scope and the baseline review is closed):

```sql
CREATE OR REPLACE FUNCTION public.release_available_commissions()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_count int := 0;
  r record;
begin
  for r in
    select id, earner_id, amount_cents, order_id, level
    from public.commissions
    where status = 'pending' and available_at <= now()
    for update skip locked
  loop
    update public.commissions set status = 'available' where id = r.id;
    insert into public.ledger (member_id, type, amount_cents, ref_id, note)
    values (r.earner_id, 'commission', r.amount_cents, r.order_id::text, 'Level ' || r.level || ' commission');
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$function$
```

Safeguards confirmed, by direct synthetic-data testing (not just reading
the code — see §5):

- **Cannot double-release.** The loop only ever selects rows where
  `status = 'pending'`. The first thing it does per row is flip that row
  to `'available'` — so a second invocation (sequential or concurrent)
  never sees it again. `FOR UPDATE SKIP LOCKED` additionally protects the
  concurrent case (two overlapping cron runs, or a cron run overlapping a
  manual retry) by having the second transaction simply skip any row the
  first has already locked, rather than blocking or double-processing it.
- **Cannot release unavailable funds.** `available_at <= now()` excludes
  anything still inside its hold period. Rows already `'available'` or
  `'reversed'` are excluded by the `status = 'pending'` filter — a
  reversed commission is never paid out, however long it's been pending.
- **Grants are correctly locked down**: confirmed via
  `has_function_privilege` on both Production and the isolated test
  project — only `service_role` can execute it; `anon` and
  `authenticated` cannot call it directly even if they discovered its
  name.

One **pre-existing, out-of-scope observation**: nothing in the committed
migrations or application code (checked: no references to
`orders.refunded_at` or `orders.refundable_until` anywhere in `app/` or
`lib/`) ever transitions a commission to `'reversed'` when an order is
refunded. In other words, the `'reversed'` status and the refund columns
exist in the schema, but the refund → commission-reversal pipeline doesn't
appear to be wired up yet anywhere in the app. This means a commission on
an order that gets refunded during its hold period would currently still
release normally once `available_at` passes, because nothing marks it
`'reversed'`. This is **not** something the cron scheduler or this
function introduces or can fix on its own — it's a gap in the (apparently
not-yet-built) refund-handling flow elsewhere in the app. Flagging for
your awareness; out of scope for "make the scheduler work," not changed
here.

## 5. Tests run

### A. Route-handler unit tests (new file, committed)

`test/frontend/release-commissions-cron-route.test.ts` — follows the same
pattern as the existing `nowpayments-webhook-route.test.ts`: the real route
file, with `createAdminClient` and `logSystemEvent` mocked, a throwaway
`CRON_SECRET` value set only for the test process, no real Supabase
project, no real secret. **10/10 passing:**

1. No `CRON_SECRET` configured → 503, RPC never called.
2. `CRON_SECRET` set, no `Authorization` header → 401, RPC never called.
3. `CRON_SECRET` set, wrong bearer token → 401, RPC never called.
4. Header missing the `Bearer ` prefix (raw value matches the secret) →
   401 — confirms there's no loose/partial match.
5. Case-sensitivity check (secret differs only in case) → 401 — confirms
   exact match, no normalization.
6. Correct bearer token → 200, `{ ok: true, released: N }`, RPC called
   with `'release_available_commissions'`.
7. `released = 0` → `logSystemEvent` **not** called (matches the route's
   own `if (released > 0)` gate).
8. `released > 0` → `logSystemEvent('background_job_success', ...)`
   called with the right payload shape.
9. RPC returns an error → 500, `{ ok: false }`, `logSystemEvent`
   called with `'commission_release_failure'` and the error message.
10. RPC call itself rejects (network-style failure) → 500, no throw.

```
Test Files  1 passed (1)
     Tests  10 passed (10)
```

### B. Database safeguard tests (synthetic data, isolated test project, rolled back)

Run against `xcvoipvsnyojmraeoyfp` inside a single `BEGIN...ROLLBACK`
transaction — nothing persisted, confirmed clean afterward (zero residual
rows for every synthetic id used, checked post-rollback). Synthetic member,
order, and four commissions covering every status:

| commission | starting status | available_at | expected after run 1 |
|---|---|---|---|
| level 1 | pending | 1 day ago (due) | → **available**, released |
| level 2 | pending | 10 days from now (not due) | stays pending |
| level 3 | **available** (prior run) | 5 days ago | unchanged, **no new ledger row** |
| level 4 | **reversed** | 1 day ago (would be due) | unchanged, never released |

**Results:**

- Run 1: `released_run1 = 1` (only level 1). Resulting statuses exactly as
  the table above predicts. Ledger after run 1: exactly one row,
  `{"type":"commission","amount_cents":500}` — the level-1 commission only.
- Run 2 (immediate re-run, simulating a duplicate/overlapping cron
  invocation): `released_run2 = 0`, ledger row count **unchanged at 1**.
  Confirms no double-release on repeat invocation.
- Post-rollback check: zero residual rows for every synthetic id in
  `profiles`, `commissions`, `packages` — the isolated test project's real
  data is untouched.

This directly exercises exactly what task item 4 asked for: the function
cannot release the same commission twice, and cannot release funds that
are not yet due, already released, or reversed.

## 6. Adding `CRON_SECRET` to Vercel — do this yourself, not in chat

**Never paste the secret value into this chat.** Do it directly in Vercel:

1. Generate a strong random value yourself, e.g. on your own machine:
   `openssl rand -hex 32` (or any password manager's "generate" function).
   Keep it only in Vercel and your own secrets manager — nowhere else.
2. Vercel dashboard → your `vantora-app` project → **Settings → Environment
   Variables** → **Add New**.
   - Name: `CRON_SECRET`
   - Value: the value you generated (paste it directly into Vercel's
     field, not here)
   - Environment: check **Production** (required, so the real daily cron
     stops 503'ing). Optionally also check **Preview** if you want this
     `nowpayments-sandbox-test` branch's own preview deployment to be able
     to run/test the route too — Vercel lets you scope a Preview value to
     just this git branch, which keeps it separate from whatever you set
     for Production.
   - Mark it **Sensitive** (Vercel's "sensitive" toggle) so its value is
     never shown again in the dashboard or API after you save it.
3. Save. **No redeploy is required** for an existing deployment to pick up
   a new env var on Vercel — but the var only takes effect on deployments
   created *after* you save it, so the very next deploy (or the current
   Production deployment, if Vercel applies it to already-running
   functions — behavior here is Vercel's, not this app's) will have it.
   If you want to be certain the *current* Production deployment is
   serving with the new value, trigger a redeploy of the existing
   Production deployment from the Vercel dashboard (Deployments → ⋯ →
   Redeploy) once the env var is saved — that's a dashboard action you'd
   take yourself; I have not done this and would not without your
   go-ahead, since it's a Production deploy action.
4. Equivalently, from the Vercel CLI on your own machine:
   `vercel env add CRON_SECRET production` (and `preview` for the branch
   scope), which prompts you to paste the value locally — still never
   through this chat.

## 7. Verifying the scheduler actually works, once `CRON_SECRET` is set

Two ways, neither of which fights the SSO protection wall mentioned in §3:

1. **Wait for the next scheduled run and check Vercel's own Cron Jobs
   dashboard.** Vercel project → **Settings → Cron Jobs** (or the
   "Cron Jobs" tab in some UI versions) lists each configured cron with
   its last-run status and a link to that invocation's function logs. This
   is the most direct confirmation: a 200 there, together with the
   `[cron:release-commissions] ok released=N` line this route already
   logs via `console.log`, is a clean pass. A 503/401 there after you've
   set the var would mean the var didn't take effect on the deployment
   Vercel is invoking — worth a redeploy (§6 step 3).
2. **Query `system_events` directly** (read-only, in Supabase, no app
   changes needed): since `system_events` is now live in Production
   (§3), a failed run writes a `commission_release_failure` row there
   with the real error message, and a *successful* run with `released > 0`
   writes a `background_job_success` row. If the very next scheduled run
   happens to have nothing to release (`released = 0`), it won't write a
   row there (the route only logs success when `released > 0`), so an
   absence of rows isn't itself a failure signal — pair this with #1's
   Vercel-side 200/log for the "ran, but had nothing to do" case.
3. (Optional, requires access to Vercel's own "Protection Bypass for
   Automation" feature, which is a separate Vercel setting you'd enable
   yourself in **Settings → Deployment Protection**): a one-off manual
   `curl -H "Authorization: Bearer <value>" -H "x-vercel-protection-bypass: <bypass-secret>" https://vantora-app.vercel.app/api/cron/release-commissions`
   would let you trigger and observe one invocation on demand, outside the
   daily schedule. This is optional and only worth doing if you want to
   confirm immediately rather than waiting for 03:00 UTC; it needs the
   bypass secret set up in Vercel first, which is a separate action you'd
   take in the dashboard.

## Summary — the one action needed from you

Everything in the application and database is already correct and tested:
the auth gate, the fail-closed 503, the exact-match bearer check, and the
database function's double-release/unavailable-funds safeguards all behave
as intended. **The only thing standing between today's 503 and a working
daily release is adding the `CRON_SECRET` environment variable in the
Vercel dashboard yourself** (§6) — no code or migration change is needed
for that. Once it's set, use either verification method in §7 to confirm
the next run actually releases correctly.
