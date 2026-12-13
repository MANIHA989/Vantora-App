import type { ReactNode } from 'react';
import TradingTabs from '@/components/admin/TradingTabs';

// Shared chrome for the Admin Trading Panel. The outer app/admin/layout.tsx
// already ran requireAdmin() and rendered the main dash nav/shell - this
// just adds the trading section's own sub-nav inside that shell, the same
// way app/admin/pools or app/admin/signals add their own page content
// inside it, so this never duplicates the admin-only check or the outer
// layout.
export default function TradingLayout({ children }: { children: ReactNode }) {
  return (
    <div className="dash-card trading">
      <TradingTabs />
      {children}
    </div>
  );
}
