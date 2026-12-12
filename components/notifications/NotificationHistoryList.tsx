'use client';

import { useState, useTransition } from 'react';
import { createClient } from '@/lib/supabase/client';
import type { NotificationRow } from '@/lib/notifications';
import { NotificationCard } from './NotificationBell';

// Client-side list for the full notification history page. Takes the
// server-rendered initial rows (so the page works and is indexable without
// JS) and lets the member/admin mark individual rows, or everything, as
// read without a full page reload. Every update goes through the browser
// client under the viewer's own session, so RLS still enforces "only your
// own rows" - this component has no special privileges.
export default function NotificationHistoryList({ initial }: { initial: NotificationRow[] }) {
  const [items, setItems] = useState(initial);
  const [isPending, startTransition] = useTransition();

  const hasUnread = items.some((n) => !n.read_at);

  async function markRead(id: string) {
    setItems((prev) => prev.map((n) => (n.id === id ? { ...n, read_at: n.read_at ?? new Date().toISOString() } : n)));
    const supabase = createClient();
    await supabase.from('notifications').update({ read_at: new Date().toISOString() }).eq('id', id).is('read_at', null);
  }

  function markAllRead() {
    startTransition(async () => {
      setItems((prev) => prev.map((n) => ({ ...n, read_at: n.read_at ?? new Date().toISOString() })));
      const supabase = createClient();
      await supabase.from('notifications').update({ read_at: new Date().toISOString() }).is('read_at', null);
    });
  }

  if (items.length === 0) {
    return <div className="trading-empty">No notifications yet. Important updates about your account will show up here.</div>;
  }

  return (
    <div className="notif-history">
      <div className="notif-history-head">
        <span className="muted">{items.length} notification{items.length === 1 ? '' : 's'}</span>
        <button type="button" className="btn-outline" disabled={!hasUnread || isPending} onClick={markAllRead}>
          {isPending ? 'Marking…' : 'Mark all read'}
        </button>
      </div>
      <div className="notif-history-list">
        {items.map((n) => (
          <NotificationCard key={n.id} n={n} onRead={markRead} />
        ))}
      </div>
    </div>
  );
}
