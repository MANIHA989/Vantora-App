import type { ReactNode } from 'react';
import { requireMember } from '@/lib/auth';
import NotificationBell from '@/components/notifications/NotificationBell';

const NAV = [
  { href: '/dashboard', label: 'Dashboard' },
  { href: '/dashboard/lessons', label: 'My lessons' },
  { href: '/dashboard/signals', label: 'Signals' },
  { href: '/dashboard/trading', label: 'Trading' },
  { href: '/dashboard/staking', label: 'Staking (testnet)' },
  { href: '/dashboard/team', label: 'My team' },
  { href: '/dashboard/commissions', label: 'Commissions' },
  { href: '/dashboard/withdrawals', label: 'Withdrawals' },
  { href: '/dashboard/profile', label: 'Profile' },
];
const SOON = ['Rank & pools'];

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const { profile } = await requireMember();
  return (
    <div className="dash">
      <nav className="dash-nav" aria-label="Member menu">
        <a className="logo" href="/"><span className="logo-mark" aria-hidden="true">V</span>Vantora</a>
        <span className="dash-who">{profile.full_name || profile.email}</span>
        <div className="dash-bell-wrap"><NotificationBell historyHref="/dashboard/notifications" /></div>
        {NAV.map((n) => <a key={n.href} href={n.href}>{n.label}</a>)}
        {SOON.map((s) => <span key={s} className="dash-soon">{s} <small>soon</small></span>)}
        {profile.role === 'admin' && <a href="/admin">Admin panel</a>}
        <form action="/auth/signout" method="post">
          <button type="submit" className="dash-out">Log out</button>
        </form>
      </nav>
      <main id="main" className="dash-main">{children}</main>
    </div>
  );
}
