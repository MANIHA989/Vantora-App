-- Centralized notification system for Vantora.
--
-- Design summary
-- --------------
-- One flat `notifications` table, one row per (recipient, event). Every row
-- already belongs to exactly one profile (`user_id`), member or admin alike,
-- so a single RLS policy ("user_id = auth.uid()") is enough to keep members
-- from ever seeing each other's or admins' notifications, and to keep admin
-- notifications invisible to ordinary members - there is no separate
-- "admin can see everything" policy to misconfigure.
--
-- Rows are NEVER inserted by application code. They are produced exclusively
-- by SECURITY DEFINER trigger functions that fire on the tables that already
-- hold the real financial/operational truth (orders, withdrawals,
-- commissions, entitlements, trading_*, profiles). This is what makes the
-- notifications genuine: a notification can only exist because the
-- corresponding row (a paid order, a sent withdrawal, a posted trading
-- credit, ...) actually exists, and each trigger fires at most once per row
-- change, which is what prevents duplicates. Nothing in this migration
-- changes any accounting rule, cap, commission split, or payment/trading
-- logic - these triggers only *read* already-committed values to compose a
-- human-readable message after the fact.
--
-- `authenticated` gets SELECT and UPDATE only (no INSERT, no DELETE), so a
-- member or admin can read and mark-as-read their own notifications through
-- the normal session-bound client, but can never create or delete one. A
-- second guard trigger further restricts UPDATE to flipping `read_at` from
-- null to a timestamp - nothing else on the row can be changed, and a read
-- notification can't be marked unread again.

-- ---------------------------------------------------------------------
-- 1. Table
-- ---------------------------------------------------------------------

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  audience text not null check (audience in ('member', 'admin')),
  type text not null,
  title text not null,
  body text,
  link text,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

comment on table public.notifications is
  'One row per (recipient, event). Only ever written by the SECURITY DEFINER trigger functions below, never directly by application code - that is what keeps every notification tied to a genuine, already-committed event on another table.';

create index notifications_user_created_idx on public.notifications (user_id, created_at desc);
create index notifications_user_unread_idx on public.notifications (user_id) where read_at is null;

alter table public.notifications enable row level security;

-- Members and admins alike may only ever see their own notifications.
-- This is the entire admin/member separation: an admin notification's
-- user_id is a specific admin's profile id, so this same policy already
-- keeps it invisible to every member.
create policy notifications_select_own
  on public.notifications for select
  using (user_id = auth.uid());

-- Allowed to update their own rows; the trigger below further restricts
-- *what* can change (read_at only, and only null -> non-null).
create policy notifications_update_own
  on public.notifications for update
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- Deliberately no insert/delete policy for authenticated or anon: a
-- notification can only be created by the SECURITY DEFINER functions
-- below (which run as the table owner and so bypass RLS), and can never
-- be deleted from the app at all.

grant select, update on public.notifications to authenticated;

-- ---------------------------------------------------------------------
-- 2. Update guard: only read_at may change, and only null -> timestamp
-- ---------------------------------------------------------------------

create or replace function public.guard_notifications_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.user_id is distinct from old.user_id
     or new.audience is distinct from old.audience
     or new.type is distinct from old.type
     or new.title is distinct from old.title
     or new.body is distinct from old.body
     or new.link is distinct from old.link
     or new.created_at is distinct from old.created_at then
    raise exception 'Only read_at can be changed on a notification';
  end if;
  if old.read_at is not null and new.read_at is null then
    raise exception 'A notification cannot be marked unread';
  end if;
  return new;
end;
$$;

create trigger notifications_guard_upd
  before update on public.notifications
  for each row execute function public.guard_notifications_update();

-- ---------------------------------------------------------------------
-- 3. Helpers used by every event trigger below
-- ---------------------------------------------------------------------

create or replace function public.notify_user(
  p_user_id uuid,
  p_audience text,
  p_type text,
  p_title text,
  p_body text,
  p_link text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_user_id is null then
    return;
  end if;
  insert into public.notifications (user_id, audience, type, title, body, link)
  values (p_user_id, p_audience, p_type, p_title, p_body, p_link);
end;
$$;

create or replace function public.notify_all_admins(
  p_type text,
  p_title text,
  p_body text,
  p_link text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.notifications (user_id, audience, type, title, body, link)
  select id, 'admin', p_type, p_title, p_body, p_link
  from public.profiles
  where role = 'admin';
end;
$$;

-- SECURITY FIX (post-review): these two helpers are not trigger functions,
-- so Postgres does not block calling them directly - and this project's
-- default privileges on new functions in `public` grant EXECUTE to anon,
-- authenticated and service_role unless explicitly revoked (confirmed
-- against this project's pg_default_acl). Being SECURITY DEFINER, an
-- un-revoked grant would let any API caller forge an arbitrary
-- notification, with an arbitrary user_id/title/body/link, into anyone's
-- feed. Revoking from all three closes the direct-RPC path; the trigger
-- functions below still call these successfully because a SECURITY
-- DEFINER function executes as its owner (postgres), which is unaffected
-- by grants on the functions it calls internally.
revoke execute on function public.notify_user(uuid, text, text, text, text, text) from public, anon, authenticated, service_role;
revoke execute on function public.notify_all_admins(text, text, text, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- 4. New member registration -> admins
-- ---------------------------------------------------------------------

create or replace function public.trg_notify_new_member()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.notify_all_admins(
    'member_registered',
    'New member registered',
    coalesce(nullif(new.full_name, ''), new.email) || ' just created an account.',
    '/admin/members'
  );
  return new;
end;
$$;

create trigger notify_new_member_ins
  after insert on public.profiles
  for each row execute function public.trg_notify_new_member();

-- ---------------------------------------------------------------------
-- 5. Important account updates -> member (wallet address changed)
-- ---------------------------------------------------------------------

create or replace function public.trg_notify_wallet_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.trc20_wallet is distinct from old.trc20_wallet then
    perform public.notify_user(
      new.id, 'member', 'wallet_updated', 'Wallet address updated',
      'Your payout wallet address was changed. For your security, withdrawals are held briefly after a wallet change.',
      '/dashboard/profile'
    );
  end if;
  return new;
end;
$$;

create trigger notify_wallet_upd
  after update on public.profiles
  for each row execute function public.trg_notify_wallet_update();

-- ---------------------------------------------------------------------
-- 6. Deposits (orders) -> member success/failure/refund, admin new order
-- ---------------------------------------------------------------------

create or replace function public.trg_notify_order_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.notify_all_admins(
    'deposit_new',
    'New deposit order',
    'A new order for ' || to_char(new.amount_cents / 100.0, 'FM999999990.00') || ' USDT was created.',
    '/admin/orders'
  );
  return new;
end;
$$;

create trigger notify_order_ins
  after insert on public.orders
  for each row execute function public.trg_notify_order_insert();

create or replace function public.trg_notify_order_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status is distinct from old.status then
    if new.status = 'paid' then
      perform public.notify_user(
        new.member_id, 'member', 'deposit_paid', 'Deposit successful',
        'Your payment of ' || to_char(new.amount_cents / 100.0, 'FM999999990.00') || ' USDT was confirmed.',
        '/dashboard'
      );
    elsif new.status = 'expired' then
      perform public.notify_user(
        new.member_id, 'member', 'deposit_failed', 'Deposit failed',
        'Your payment could not be completed in time and the order expired. Please try again.',
        '/dashboard'
      );
    elsif new.status = 'refunded' then
      perform public.notify_user(
        new.member_id, 'member', 'deposit_refunded', 'Deposit refunded',
        'Your payment of ' || to_char(new.amount_cents / 100.0, 'FM999999990.00') || ' USDT was refunded.',
        '/dashboard'
      );
    end if;
  end if;
  return new;
end;
$$;

create trigger notify_order_upd
  after update on public.orders
  for each row execute function public.trg_notify_order_update();

-- ---------------------------------------------------------------------
-- 7. Withdrawals -> member submitted/approved/rejected/sent, admin new request
-- ---------------------------------------------------------------------

create or replace function public.trg_notify_withdrawal_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.notify_user(
    new.member_id, 'member', 'withdrawal_submitted', 'Withdrawal request submitted',
    'Your request for ' || to_char(new.amount_cents / 100.0, 'FM999999990.00') || ' USDT is awaiting review.',
    '/dashboard/withdrawals'
  );
  perform public.notify_all_admins(
    'withdrawal_new',
    'New withdrawal request',
    'A member requested a withdrawal of ' || to_char(new.amount_cents / 100.0, 'FM999999990.00') || ' USDT.',
    '/admin/withdrawals'
  );
  return new;
end;
$$;

create trigger notify_withdrawal_ins
  after insert on public.withdrawals
  for each row execute function public.trg_notify_withdrawal_insert();

create or replace function public.trg_notify_withdrawal_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status is distinct from old.status then
    if new.status = 'approved' then
      perform public.notify_user(
        new.member_id, 'member', 'withdrawal_approved', 'Withdrawal approved',
        'Your withdrawal request was approved and will be sent soon.',
        '/dashboard/withdrawals'
      );
    elsif new.status = 'rejected' then
      perform public.notify_user(
        new.member_id, 'member', 'withdrawal_rejected', 'Withdrawal rejected',
        case when new.reason is not null and new.reason <> '' then 'Reason: ' || new.reason
             else 'Your withdrawal request was rejected.' end,
        '/dashboard/withdrawals'
      );
    elsif new.status = 'sent' then
      perform public.notify_user(
        new.member_id, 'member', 'withdrawal_sent', 'Withdrawal sent',
        'Your withdrawal of ' || to_char(new.amount_cents / 100.0, 'FM999999990.00') || ' USDT has been sent.'
          || case when new.tx_hash is not null then ' Tx: ' || new.tx_hash else '' end,
        '/dashboard/withdrawals'
      );
    end if;
  end if;
  return new;
end;
$$;

create trigger notify_withdrawal_upd
  after update on public.withdrawals
  for each row execute function public.trg_notify_withdrawal_update();

-- ---------------------------------------------------------------------
-- 8. Commissions -> member credited
-- ---------------------------------------------------------------------

create or replace function public.trg_notify_commission_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.amount_cents > 0 then
    perform public.notify_user(
      new.earner_id, 'member', 'commission_credited', 'Commission credited',
      to_char(new.amount_cents / 100.0, 'FM999999990.00') || ' USDT commission credited (level ' || new.level || ').',
      '/dashboard/commissions'
    );
  end if;
  return new;
end;
$$;

create trigger notify_commission_ins
  after insert on public.commissions
  for each row execute function public.trg_notify_commission_insert();

-- ---------------------------------------------------------------------
-- 9. Membership / course access updates -> member
-- ---------------------------------------------------------------------

create or replace function public.trg_notify_entitlement_upsert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' or (tg_op = 'UPDATE' and new.tier is distinct from old.tier) then
    perform public.notify_user(
      new.member_id, 'member', 'membership_updated', 'Membership updated',
      'Your course access is now tier ' || new.tier || '.',
      '/dashboard/lessons'
    );
  end if;
  return new;
end;
$$;

create trigger notify_entitlement_iu
  after insert or update on public.entitlements
  for each row execute function public.trg_notify_entitlement_upsert();

-- ---------------------------------------------------------------------
-- 10. Trading allocations -> member opened/status change
-- ---------------------------------------------------------------------

create or replace function public.trg_notify_allocation_iu()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    perform public.notify_user(
      new.member_id, 'member', 'trading_allocation_opened', 'New trading allocation',
      'A trading allocation of ' || to_char(new.principal_cents / 100.0, 'FM999999990.00') || ' USDT was opened for you.',
      '/dashboard/trading/allocations/' || new.id
    );
  elsif tg_op = 'UPDATE' and new.status is distinct from old.status then
    perform public.notify_user(
      new.member_id, 'member', 'trading_allocation_status', 'Trading allocation update',
      'Your trading allocation status changed to "' || new.status || '".',
      '/dashboard/trading/allocations/' || new.id
    );
  end if;
  return new;
end;
$$;

create trigger notify_allocation_iu
  after insert or update on public.trading_allocations
  for each row execute function public.trg_notify_allocation_iu();

-- ---------------------------------------------------------------------
-- 11. Trading P&L credited (or loss recorded) -> member
-- ---------------------------------------------------------------------

create or replace function public.trg_notify_allocation_credit_ins()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_member_id uuid;
begin
  select member_id into v_member_id
  from public.trading_allocations
  where id = new.allocation_id;

  -- CORRECTNESS FIX (post-review): post_trading_pnl_period() inserts a row
  -- for every eligible allocation each period, including ones clamped to
  -- exactly 0 cents (an allocation already fully capped gets a 0-cent row
  -- as part of its duplicate-credit guard). A 0-cent row is not a real
  -- credit or loss - nothing was paid out or deducted - so it must not
  -- generate a "profit credited" notification.
  if v_member_id is not null and new.credited_amount_cents <> 0 then
    perform public.notify_user(
      v_member_id, 'member', 'trading_pnl_credited',
      case when new.credited_amount_cents >= 0 then 'Trading profit credited' else 'Trading loss recorded' end,
      to_char(abs(new.credited_amount_cents) / 100.0, 'FM999999990.00') || ' USDT '
        || case when new.credited_amount_cents >= 0 then 'profit was credited to' else 'loss was recorded against' end
        || ' your trading allocation.',
      '/dashboard/trading/profit'
    );
  end if;
  return new;
end;
$$;

create trigger notify_allocation_credit_ins
  after insert on public.trading_allocation_credits
  for each row execute function public.trg_notify_allocation_credit_ins();

-- ---------------------------------------------------------------------
-- 12. Trading events requiring admin attention
-- ---------------------------------------------------------------------

create or replace function public.trg_notify_trade_ins()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status = 'unverified' then
    perform public.notify_all_admins(
      'trading_trade_new', 'New trade needs verification',
      new.symbol || ' trade recorded and is awaiting verification.',
      '/admin/trading/trades'
    );
  end if;
  return new;
end;
$$;

create trigger notify_trade_ins
  after insert on public.trading_trades
  for each row execute function public.trg_notify_trade_ins();

create or replace function public.trg_notify_period_reversed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status is distinct from old.status and new.status = 'reversed' then
    perform public.notify_all_admins(
      'trading_period_reversed', 'P&L period reversed',
      'A posted trading P&L period was reversed. A corrected replacement period may be needed.',
      '/admin/trading/pnl'
    );
  end if;
  return new;
end;
$$;

create trigger notify_period_reversed_upd
  after update on public.trading_pnl_periods
  for each row execute function public.trg_notify_period_reversed();

-- ---------------------------------------------------------------------
-- 13. Signals-plan subscription granted -> member
-- ---------------------------------------------------------------------
--
-- grant_signal_subscription(p_order_id) is only ever called from
-- markOrderPaid() after an order's status has genuinely transitioned to
-- 'paid' (markOrderPaid() short-circuits and returns before that call if
-- the order was already paid, so this never fires twice for one order).
-- It inserts exactly one new signal_subscriptions row, always with
-- status = 'active' - there is no code path that inserts a row for a
-- failed or incomplete payment, so this AFTER INSERT trigger only ever
-- observes a genuinely granted subscription. The status = 'active' guard
-- below is kept anyway as a defensive, no-cost condition in case that
-- ever changes.

create or replace function public.trg_notify_signal_subscription_ins()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan_name text;
begin
  if new.status = 'active' then
    select name into v_plan_name from public.signal_plans where id = new.plan_id;
    perform public.notify_user(
      new.member_id, 'member', 'signal_subscription_active', 'Signals subscription active',
      coalesce(v_plan_name, 'Your signals plan') || ' is now active until '
        || to_char(new.ends_at, 'FMMonth FMDD, YYYY') || '.',
      '/dashboard/signals'
    );
  end if;
  return new;
end;
$$;

create trigger notify_signal_subscription_ins
  after insert on public.signal_subscriptions
  for each row execute function public.trg_notify_signal_subscription_ins();

-- ---------------------------------------------------------------------
-- 14. Trading profit/loss reversal -> the specific affected member
-- ---------------------------------------------------------------------
--
-- reverse_trading_pnl_period() never inserts a new trading_allocation_credits
-- row; it UPDATEs each affected existing row, backfilling reversal_ledger_id
-- from null to the new reversal ledger entry's id (confirmed by reading the
-- function directly). The existing guard trigger on this table
-- (trg_trading_allocation_credits_guard) does NOT protect reversal_ledger_id
-- specifically - it only blocks changes to requested_amount_cents,
-- credited_amount_cents, allocation_id and period_id (confirmed by reading
-- that trigger function directly against production). The real reason the
-- "null -> not null" transition below can only ever happen once per row is
-- that reverse_trading_pnl_period() itself can only run once per period:
-- it requires the period's status to be 'posted' and immediately flips it
-- to 'reversed', so a period can never be reversed a second time, and every
-- credit row belongs to exactly one period. That is what makes this
-- duplicate-safe, without any extra bookkeeping on this trigger's part.
-- Rows whose credited_amount_cents was already 0 (see section 11 above)
-- are skipped, for the same reason a 0-cent credit never notified: no
-- money was ever actually credited or deducted on them, so there is
-- nothing to reverse from the member's point of view.

create or replace function public.trg_notify_allocation_credit_reversed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_member_id uuid;
begin
  if new.reversal_ledger_id is not null
     and old.reversal_ledger_id is null
     and new.credited_amount_cents <> 0 then

    select member_id into v_member_id
    from public.trading_allocations
    where id = new.allocation_id;

    if v_member_id is not null then
      perform public.notify_user(
        v_member_id, 'member', 'trading_pnl_reversed',
        case when new.credited_amount_cents > 0 then 'Trading profit reversed' else 'Trading loss reversed' end,
        'A previously '
          || case when new.credited_amount_cents > 0 then 'credited profit of ' else 'recorded loss of ' end
          || to_char(abs(new.credited_amount_cents) / 100.0, 'FM999999990.00')
          || ' USDT on your trading allocation was reversed as a correction to a prior trading record. '
          || 'This is not a new deposit, withdrawal, or charge.',
        '/dashboard/trading/profit'
      );
    end if;
  end if;
  return new;
end;
$$;

create trigger notify_allocation_credit_reversed_upd
  after update on public.trading_allocation_credits
  for each row execute function public.trg_notify_allocation_credit_reversed();
