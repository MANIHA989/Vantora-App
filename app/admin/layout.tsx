import type { ReactNode } from 'react';
import { requireAdmin } from '@/lib/auth';
import NotificationBell from '@/components/notifications/NotificationBell';

const NAV = [
  { href: '/admin', label: 'Overview' },
  { href: '/admin/members', label: 'Members' },
  { href: '/admin/orders', label: 'Orders' },
  { href: '/admin/signals', label: 'Signals' },
  { href: '/admin/withdrawals', label: 'Withdrawals' },
  { href: '/admin/pools', label: 'Ranks & pools' },
  { href: '/admin/trading', label: 'Trading' },
];

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const { profile } = await requireAdmin();
  return (
    <div className="dash">
      <nav className="dash-nav" aria-label="Admin menu">
        <a className="logo" href="/"><span className="logo-mark" aria-hidden="true">V</span>Vantora</a>
        <span className="dash-who">Admin: {profile.full_name || profile.email}</span>
        <div className="dash-bell-wrap"><NotificationBell historyHref="/admin/notifications" /></div>
        {NAV.map((n) => <a key={n.href} href={n.href}>{n.label}</a>)}
        <a href="/dashboard">Back to member area</a>
        <form action="/auth/signout" method="post">
          <button type="submit" className="dash-out">Log out</button>
        </form>
      </nav>
      <main id="main" className="dash-main">{children}</main>
    </div>
  );
}
