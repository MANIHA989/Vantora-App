import type { ReactNode } from 'react';
import MemberTradingTabs from '@/components/dashboard/MemberTradingTabs';

// Shared chrome for the Member Trading Dashboard. The outer
// app/dashboard/layout.tsx already ran requireMember() and rendered the
// main dash nav/shell; this only adds this section's own sub-nav inside
// it, the same way app/dashboard/commissions or .../withdrawals add
// their own content - no auth or data access happens here.
export default function MemberTradingLayout({ children }: { children: ReactNode }) {
  return (
    <div className="dash-card trading">
      <MemberTradingTabs />
      {children}
    </div>
  );
}
