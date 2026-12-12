'use client';

import { useEffect, useRef, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { notificationIcon, timeAgo, type NotificationRow } from '@/lib/notifications';

const PAGE_SIZE = 8;
const POLL_MS = 30000;

// Notification bell + dropdown, shared by the member and admin dash-navs.
// Reads/updates go through the browser client with the user's own session,
// so RLS ("user_id = auth.uid()") is what actually keeps a member from ever
// seeing another member's - or an admin's - notifications, not anything in
// this component.
export default function NotificationBell({ historyHref }: { historyHref: string }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationRow[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  async function loadUnreadCount() {
    const supabase = createClient();
    const { count, error: countError } = await supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .is('read_at', null);
    if (!countError) setUnreadCount(count ?? 0);
  }

  async function loadRecent() {
    setLoading(true);
    setError(null);
    const supabase = createClient();
    const { data, error: listError } = await supabase
      .from('notifications')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(PAGE_SIZE)
      .returns<NotificationRow[]>();
    if (listError) setError('Could not load notifications.');
    else setItems(data ?? []);
    setLoading(false);
  }

  useEffect(() => {
    loadUnreadCount();
    const id = setInterval(loadUnreadCount, POLL_MS);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (open) loadRecent();
  }, [open]);

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, []);

  async function markRead(id: string) {
    setItems((prev) => prev.map((n) => (n.id === id ? { ...n, read_at: n.read_at ?? new Date().toISOString() } : n)));
    setUnreadCount((c) => Math.max(0, c - 1));
    const supabase = createClient();
    await supabase.from('notifications').update({ read_at: new Date().toISOString() }).eq('id', id).is('read_at', null);
  }

  async function markAllRead() {
    const unreadIds = items.filter((n) => !n.read_at).map((n) => n.id);
    setItems((prev) => prev.map((n) => ({ ...n, read_at: n.read_at ?? new Date().toISOString() })));
    setUnreadCount(0);
    const supabase = createClient();
    await supabase.from('notifications').update({ read_at: new Date().toISOString() }).is('read_at', null);
    void unreadIds;
  }

  return (
    <div className="notif-bell-wrap" ref={wrapRef}>
      <button
        type="button"
        className="notif-bell"
        aria-label={`Notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ''}`}
        onClick={() => setOpen((o) => !o)}
      >
        <span aria-hidden="true">{'\u{1F514}'}</span>
        {unreadCount > 0 && <span className="notif-badge">{unreadCount > 99 ? '99+' : unreadCount}</span>}
      </button>

      {open && (
        <div className="notif-dropdown" role="menu">
          <div className="notif-dropdown-head">
            <strong>Notifications</strong>
            {items.some((n) => !n.read_at) && (
              <button type="button" className="notif-markall" onClick={markAllRead}>Mark all read</button>
            )}
          </div>

          <div className="notif-dropdown-body">
            {loading && <div className="notif-empty">Loading…</div>}
            {!loading && error && <div className="notif-empty notif-error">{error}</div>}
            {!loading && !error && items.length === 0 && (
              <div className="notif-empty">You&apos;re all caught up - no notifications yet.</div>
            )}
            {!loading && !error && items.map((n) => (
              <NotificationCard key={n.id} n={n} onRead={markRead} />
            ))}
          </div>

          <a href={historyHref} className="notif-viewall" onClick={() => setOpen(false)}>View all notifications</a>
        </div>
      )}
    </div>
  );
}

export function NotificationCard({ n, onRead }: { n: NotificationRow; onRead?: (id: string) => void }) {
  const unread = !n.read_at;
  const content = (
    <>
      <span className="notif-icon" aria-hidden="true">{notificationIcon(n.type)}</span>
      <span className="notif-text">
        <span className="notif-title">{n.title}</span>
        {n.body && <span className="notif-body">{n.body}</span>}
        <span className="notif-time">{timeAgo(n.created_at)}</span>
      </span>
      {unread && <span className="notif-dot" aria-label="Unread" />}
    </>
  );

  function handleClick() {
    if (unread && onRead) onRead(n.id);
  }

  return n.link ? (
    <a href={n.link} className={`notif-card${unread ? ' unread' : ''}`} onClick={handleClick}>
      {content}
    </a>
  ) : (
    <div className={`notif-card${unread ? ' unread' : ''}`} onClick={handleClick} role="button" tabIndex={0}>
      {content}
    </div>
  );
}
