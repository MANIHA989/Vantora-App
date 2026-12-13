'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const TABS = [
  { href: '/admin/trading', label: 'Overview' },
  { href: '/admin/trading/allocations', label: 'Allocations' },
  { href: '/admin/trading/trades', label: 'Trades' },
  { href: '/admin/trading/pnl', label: 'P&L periods' },
];

export default function TradingTabs() {
  const pathname = usePathname();
  return (
    <nav className="trading-tabs" aria-label="Trading sections">
      {TABS.map((t) => {
        const current = t.href === '/admin/trading' ? pathname === t.href : pathname.startsWith(t.href);
        return (
          <Link key={t.href} href={t.href} aria-current={current ? 'page' : undefined}>
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
