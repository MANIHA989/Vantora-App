import { requireMember } from '@/lib/auth';
import type { NotificationRow } from '@/lib/notifications';
import NotificationHistoryList from '@/components/notifications/NotificationHistoryList';

export const dynamic = 'force-dynamic';

// Full notification history for the signed-in member. No explicit
// member_id filter: RLS ("user_id = auth.uid()") already scopes this to
// the member's own rows, the same convention used throughout the member
// trading dashboard.
export default async function MemberNotificationsPage() {
  const { supabase } = await requireMember('/dashboard/notifications');

  const { data, error } = await supabase
    .from('notifications')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(100)
    .returns<NotificationRow[]>();

  return (
    <div className="dash-card">
      <h1>Notifications</h1>
      <p className="muted">Deposits, withdrawals, commissions, trading updates and other account activity.</p>
      {error ? (
        <p className="form-error">Could not load your notifications. Please refresh the page.</p>
      ) : (
        <NotificationHistoryList initial={data ?? []} />
      )}
    </div>
  );
}
