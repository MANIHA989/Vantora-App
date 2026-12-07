'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { runPoolPeriod } from '@/app/admin/pools/actions';

export default function RunPoolButton({ periodId }: { periodId: number }) {
  const router = useRouter();
  const [pending, startPending] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function run() {
    if (!confirm('Run this pool period? This pays out qualifying members and cannot be undone.')) return;
    setError(null);
    startPending(async () => {
      const res = await runPoolPeriod(periodId);
      if (!res.ok) setError(res.error ?? 'Failed');
      else router.refresh();
    });
  }

  return (
    <div>
      <button type="button" className="btn btn-gold" onClick={run} disabled={pending}>{pending ? 'Running…' : 'Run payouts'}</button>
      {error && <div className="form-error" style={{ fontSize: 12 }}>{error}</div>}
    </div>
  );
}
