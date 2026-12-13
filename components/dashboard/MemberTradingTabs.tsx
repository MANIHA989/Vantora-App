'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const TABS = [
  { href: '/dashboard/trading', label: 'Overview' },
  { href: '/dashboard/trading/allocations', label: 'My allocations' },
  { href: '/dashboard/trading/history', label: 'Trading history' },
  { href: '/dashboard/trading/profit', label: 'Profit history' },
];

export default function MemberTradingTabs() {
  const pathname = usePathname();
  return (
    <nav className="trading-tabs" aria-label="Trading sections">
      {TABS.map((t) => {
        const current = t.href === '/dashboard/trading' ? pathname === t.href : pathname.startsWith(t.href);
        return (
          <Link key={t.href} href={t.href} aria-current={current ? 'page' : undefined}>
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
