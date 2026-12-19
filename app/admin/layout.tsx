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
        <a className="logo" href="/"><span className="logo-mark" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 56 56"><path d="M10 14 L28 44 L46 14" fill="none" stroke="#6B6974" strokeWidth={2.5}/><circle cx="10" cy="14" r="6" fill="#1C1C24" stroke="#9A99A3" strokeWidth={1.5}/><circle cx="46" cy="14" r="6" fill="#1C1C24" stroke="#9A99A3" strokeWidth={1.5}/><circle cx="28" cy="44" r="8.5" fill="#F2B705"/></svg></span>Vantora</a>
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
