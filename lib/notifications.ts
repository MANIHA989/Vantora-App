// Shared helpers for the notification system. No accounting or business
// logic here - purely display formatting for rows that already exist in
// `public.notifications` (written exclusively by DB triggers, see the
// notifications migration).

export type NotificationRow = {
  id: string;
  user_id: string;
  audience: 'member' | 'admin';
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  read_at: string | null;
  created_at: string;
};

// Small icon glyph per notification type, purely cosmetic.
const ICONS: Record<string, string> = {
  member_registered: '\u{1F464}',
  wallet_updated: '\u{1F512}',
  deposit_new: '\u{1F4E5}',
  deposit_paid: '✅',
  deposit_failed: '⚠️',
  deposit_refunded: '↩️',
  withdrawal_new: '\u{1F4E4}',
  withdrawal_submitted: '\u{1F4E4}',
  withdrawal_approved: '✅',
  withdrawal_rejected: '⛔',
  withdrawal_sent: '\u{1F4B8}',
  commission_credited: '\u{1F4B0}',
  membership_updated: '\u{1F393}',
  trading_allocation_opened: '\u{1F4C8}',
  trading_allocation_status: '\u{1F4CA}',
  trading_pnl_credited: '\u{1F4C8}',
  trading_trade_new: '\u{1F4CB}',
  trading_period_reversed: '↩️',
  signal_subscription_active: '\u{1F4E1}',
  trading_pnl_reversed: '↩️',
};

export function notificationIcon(type: string): string {
  return ICONS[type] ?? '\u{1F514}';
}

// Durable, short relative time - avoids re-rendering mismatches between
// server and client by only using whole units.
export function timeAgo(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const diffSec = Math.max(0, Math.round(diffMs / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.round(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return new Date(iso).toLocaleDateString();
}
