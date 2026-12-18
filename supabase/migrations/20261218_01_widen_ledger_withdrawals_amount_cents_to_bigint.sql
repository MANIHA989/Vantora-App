-- 20261218_01_widen_ledger_withdrawals_amount_cents_to_bigint.sql
--
-- WHAT THIS FIXES (found by actual execution testing against the isolated
-- test project, not by code review alone):
--
--   public.ledger.amount_cents and public.withdrawals.amount_cents are
--   32-bit `integer` columns (max 2,147,483,647 = $21,474,836.47). But
--   request_withdrawal() computes a member's available balance as
--   SUM(ledger.amount_cents), which Postgres evaluates as `bigint`, and
--   then tries to insert -(that sum) back into the `integer` column.
--
--   Once a member's lifetime ledger sum exceeds ~$21.47M, that insert
--   raises a raw, unhandled "integer out of range" error instead of
--   failing gracefully -- confirmed by reproducing it directly against
--   vantora-trading-test (project xcvoipvsnyojmraeoyfp) on 2026-12-18.
--
-- SCOPE (deliberately narrow -- see docs/db-overflow-review-2026-12-18.md
-- for the full audit of every function touching these columns):
--
--   - ledger.amount_cents        : widened. This is the column that is
--                                   SUM()'d and then re-inserted; it is
--                                   the actual, proven crash site.
--   - withdrawals.amount_cents   : widened. Stores the same computed
--                                   value as a withdrawal's amount.
--   - request_withdrawal()'s own RETURNS TABLE(... amount_cents integer
--                                   ...) is also widened to bigint, or the
--                                   function would still truncate the
--                                   value it returns even after the two
--                                   columns above are fixed.
--
--   commissions.amount_cents and pool_payouts.amount_cents are NOT
--   touched here. Both were individually traced and found NOT to be
--   exposed to this bug:
--     - commissions.amount_cents is always (order.amount_cents * rate_bp
--       / 10000), and order.amount_cents is itself integer-bounded, so a
--       single commission can never exceed a single order's own price.
--     - pool_payouts.amount_cents already has an explicit, deliberate
--       guard in run_pool_period() ("... exceeds amount_cents column
--       range" exception) that fails safely before ever attempting the
--       insert. Leaving it as integer is a defensible existing design,
--       not a new bug; it is called out here so it is not mistaken for
--       an oversight.
--
-- SAFETY: ALTER COLUMN ... TYPE bigint on an integer column is a
-- metadata-only, non-destructive widening -- Postgres can always
-- represent every existing integer value as bigint losslessly, so no
-- data is rewritten, truncated, or at risk. Existing CHECK constraints
-- (ledger_amount_cents_check, withdrawals_amount_cents_check) are
-- revalidated automatically against the new type and are unaffected
-- (both are pure comparisons, valid under either type). No trigger on
-- either table inspects the column's type. No other function was found
-- to declare an `integer`-typed local variable that these two columns
-- feed into (request_withdrawal's only integer local, v_min_cents, is an
-- unrelated $50 minimum-withdrawal threshold, never assigned from the
-- widened columns).
--
-- This migration has been applied and exercised only in the isolated
-- test project (vantora-trading-test / xcvoipvsnyojmraeoyfp). It has NOT
-- been applied to production. It will only be applied to production
-- after separate, explicit approval.

begin;

alter table public.ledger
  alter column amount_cents type bigint;

alter table public.withdrawals
  alter column amount_cents type bigint;

-- request_withdrawal() must be dropped and recreated (not just replaced
-- with CREATE OR REPLACE) because its RETURNS TABLE column type is
-- changing (integer -> bigint), which CREATE OR REPLACE FUNCTION does
-- not allow for an OUT/TABLE column.
--
-- The body below is the CURRENT PRODUCTION FUNCTION, fetched verbatim via
-- pg_get_functiondef() on 2026-12-18, with exactly two kinds of change,
-- both confined to the already-bigint `amount_cents` value on its way
-- out of the function -- nothing about wallet checks, the 48-hour hold,
-- the settings-driven minimum, or the ledger/withdrawal linkage changes:
--   1. RETURNS TABLE(..., amount_cents integer) -> ..., amount_cents bigint)
--   2. the four `null::integer` placeholders and the final
--      `v_available_cents::integer` -> `null::bigint` / `v_available_cents`
--      (already bigint; the cast is simply removed, not changed to a
--      no-op cast, since it was the truncating cast that caused the
--      original crash once v_available_cents exceeded int4 range)
drop function if exists public.request_withdrawal();

create function public.request_withdrawal()
 returns table(ok boolean, error text, withdrawal_id uuid, amount_cents bigint)
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_member uuid := auth.uid();
  v_wallet text;
  v_wallet_updated_at timestamptz;
  v_min_cents integer;
  v_hold_hours numeric;
  v_unlocks_at timestamptz;
  v_available_cents bigint;
  v_already_pending boolean;
  v_ledger_id bigint;
  v_withdrawal_id uuid;
begin
  if v_member is null then
    return query select false, 'Not signed in.'::text, null::uuid, null::bigint;
    return;
  end if;

  perform 1 from public.profiles where id = v_member for update;

  select trc20_wallet, wallet_updated_at into v_wallet, v_wallet_updated_at
  from public.profiles where id = v_member;

  if v_wallet is null or v_wallet = '' then
    return query select false, 'Add a TRC-20 wallet address on your Profile page first.'::text, null::uuid, null::bigint;
    return;
  end if;

  select coalesce((value #>> '{}')::numeric, 5000) into v_min_cents
  from public.settings where key = 'min_withdrawal_cents';
  if v_min_cents is null then v_min_cents := 5000; end if;

  select coalesce((value #>> '{}')::numeric, 48) into v_hold_hours
  from public.settings where key = 'wallet_hold_hours';
  if v_hold_hours is null then v_hold_hours := 48; end if;

  if v_wallet_updated_at is not null then
    v_unlocks_at := v_wallet_updated_at + make_interval(hours => v_hold_hours::int) ;
    if now() < v_unlocks_at then
      return query select
        false,
        format(
          'Your wallet address was changed recently. For security, withdrawals are held for %s hours after a wallet change - about %sh left.',
          v_hold_hours::int,
          ceil(extract(epoch from (v_unlocks_at - now())) / 3600)::int
        ),
        null::uuid, null::bigint;
      return;
    end if;
  end if;

  select exists (
    select 1 from public.withdrawals
    where member_id = v_member and status = 'requested'
  ) into v_already_pending;
  if v_already_pending then
    return query select false, 'You already have a withdrawal request pending review.'::text, null::uuid, null::bigint;
    return;
  end if;

  select coalesce(sum(l.amount_cents), 0) into v_available_cents
  from public.ledger l where l.member_id = v_member;

  if v_available_cents < v_min_cents then
    return query select
      false,
      format('Minimum withdrawal is %s USDT. Your available balance is %s USDT.',
        to_char(v_min_cents / 100.0, 'FM999999990.00'),
        to_char(v_available_cents / 100.0, 'FM999999990.00')),
      null::uuid, null::bigint;
    return;
  end if;

  insert into public.ledger (member_id, type, amount_cents, note, created_by)
  values (v_member, 'withdrawal', -v_available_cents, 'Withdrawal requested', v_member)
  returning id into v_ledger_id;

  insert into public.withdrawals (member_id, amount_cents, wallet, status, ledger_id)
  values (v_member, v_available_cents, v_wallet, 'requested', v_ledger_id)
  returning id into v_withdrawal_id;

  return query select true, null::text, v_withdrawal_id, v_available_cents;
end;
$function$;

revoke all on function public.request_withdrawal() from public;
grant execute on function public.request_withdrawal() to authenticated;

commit;
