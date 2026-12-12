import { requireAdmin } from '@/lib/auth';
import type { NotificationRow } from '@/lib/notifications';
import NotificationHistoryList from '@/components/notifications/NotificationHistoryList';

export const dynamic = 'force-dynamic';

// Full notification history for the signed-in admin. Same query shape as
// the member page - RLS ("user_id = auth.uid()") is what scopes this to
// notifications addressed to this specific admin, which is also what keeps
// these admin-only notifications invisible to ordinary members.
export default async function AdminNotificationsPage() {
  const { supabase } = await requireAdmin('/admin/notifications');

  const { data, error } = await supabase
    .from('notifications')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(100)
    .returns<NotificationRow[]>();

  return (
    <div className="dash-card">
      <h1>Notifications</h1>
      <p className="muted">New deposits, withdrawal requests, member registrations and trading events needing attention.</p>
      {error ? (
        <p className="form-error">Could not load notifications. Please refresh the page.</p>
      ) : (
        <NotificationHistoryList initial={data ?? []} />
      )}
    </div>
  );
}
