-- =============================================================================
-- Vantora — Withdrawal request race-condition fix (audit finding F-1)
-- =============================================================================
--
-- PROBLEM
-- -------
-- The member-facing "request a withdrawal" action (app/dashboard/withdrawals/
-- actions.ts, requestWithdrawal()) used to be a check-then-act sequence of
-- separate statements run from Next.js against the service-role client:
--   1. read settings (min_withdrawal_cents, wallet_hold_hours)
--   2. check profile.wallet_updated_at against the hold window
--   3. sum ledger for the member's available balance
--   4. check for an existing status='requested' withdrawal
--   5. insert a negative ledger reservation
--   6. insert the withdrawal row
-- With no row lock, no serializing transaction and no unique constraint
-- backing step 4, two concurrent calls (double-click, two tabs/devices) could
-- both pass steps 1-4 before either committed step 5/6, each reserving the
-- member's full available balance - producing two withdrawal requests for
-- the same money and potentially driving the member's ledger negative if
-- both were later approved.
--
-- FIX
-- ---
-- Move the entire check-and-reserve sequence into one SECURITY DEFINER
-- Postgres function, request_withdrawal(), that:
--   - takes no member-identifying argument - it reads auth.uid() itself, so
--     a caller can only ever act on their own account (this is enforced by
--     construction, not by a client-supplied id that could be forged);
--   - takes `SELECT 1 FROM profiles WHERE id = v_member FOR UPDATE` as its
--     very first statement, which serializes every concurrent call from the
--     SAME member (second caller blocks until the first's transaction
--     commits or rolls back) without needing a separate lock table or an
--     advisory-lock hash - two different members' calls never block each
--     other;
--   - re-checks wallet-set, the wallet-change hold window, the computed
--     available balance against the minimum, and the "no existing pending
--     request" rule, all AFTER acquiring that lock, inside the same
--     transaction as the two inserts that follow;
--   - is one Postgres function call, so the whole thing is one transaction:
--     any raised exception rolls back every change made so far (the ledger
--     reservation and the withdrawal row are always both-or-neither,
--     replacing the previous manual "delete the ledger row" rollback path
--     with a real transactional guarantee).
--
-- This changes ENFORCEMENT only. The business rules themselves (minimum
-- withdrawal amount, wallet-change hold window, at most one 'requested'
-- withdrawal per member at a time) are unchanged from the current app
-- behavior - only how atomically they are checked.
--
-- No existing table, column, constraint or admin-side action is touched.
-- approveWithdrawal / markWithdrawalSent / rejectWithdrawal in
-- app/admin/withdrawals/actions.ts continue to operate on withdrawals/
-- ledger rows of the exact same shape this function produces.
-- =============================================================================

create or replace function public.request_withdrawal()
returns table (
  ok boolean,
  error text,
  withdrawal_id uuid,
  amount_cents integer
)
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
    return query select false, 'Not signed in.'::text, null::uuid, null::integer;
    return;
  end if;

  -- Serializes every concurrent call from this same member: the second
  -- concurrent caller blocks here until the first's transaction finishes
  -- (commit or rollback), so the balance/pending-request checks below can
  -- never be evaluated twice against the same stale state. Calls from a
  -- different member are never blocked by this.
  perform 1 from public.profiles where id = v_member for update;

  select trc20_wallet, wallet_updated_at into v_wallet, v_wallet_updated_at
  from public.profiles where id = v_member;

  if v_wallet is null or v_wallet = '' then
    return query select false, 'Add a TRC-20 wallet address on your Profile page first.'::text, null::uuid, null::integer;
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
        null::uuid, null::integer;
      return;
    end if;
  end if;

  select exists (
    select 1 from public.withdrawals
    where member_id = v_member and status = 'requested'
  ) into v_already_pending;
  if v_already_pending then
    return query select false, 'You already have a withdrawal request pending review.'::text, null::uuid, null::integer;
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
      null::uuid, null::integer;
    return;
  end if;

  insert into public.ledger (member_id, type, amount_cents, note, created_by)
  values (v_member, 'withdrawal', -v_available_cents, 'Withdrawal requested', v_member)
  returning id into v_ledger_id;

  insert into public.withdrawals (member_id, amount_cents, wallet, status, ledger_id)
  values (v_member, v_available_cents, v_wallet, 'requested', v_ledger_id)
  returning id into v_withdrawal_id;

  return query select true, null::text, v_withdrawal_id, v_available_cents::integer;
end;
$function$;

-- Least-privilege grants, matching the pattern used for the trading RPCs:
-- callable only by a real authenticated session (so auth.uid() resolves to
-- the actual caller), never by anon or service_role directly.
revoke all on function public.request_withdrawal() from public, anon, authenticated, service_role;
grant execute on function public.request_withdrawal() to authenticated;
