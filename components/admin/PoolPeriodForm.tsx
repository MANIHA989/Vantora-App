'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { createPoolPeriod } from '@/app/admin/pools/actions';

export default function PoolPeriodForm() {
  const router = useRouter();
  const [pending, startPending] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function submit(formData: FormData) {
    setError(null);
    startPending(async () => {
      const res = await createPoolPeriod(formData);
      if (!res.ok) setError(res.error ?? 'Failed');
      else router.refresh();
    });
  }

  return (
    <form action={submit} className="form" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: 12 }}>
      <div className="field" style={{ maxWidth: 170 }}>
        <label htmlFor="period_start">Period start</label>
        <input id="period_start" name="period_start" type="date" required />
      </div>
      <div className="field" style={{ maxWidth: 170 }}>
        <label htmlFor="period_end">Period end</label>
        <input id="period_end" name="period_end" type="date" required />
      </div>
      <div className="field" style={{ maxWidth: 170 }}>
        <label htmlFor="net_profit_usd">Net profit (USD)</label>
        <input id="net_profit_usd" name="net_profit_usd" type="number" step="0.01" min="0" required />
      </div>
      <button className="btn btn-primary" type="submit" disabled={pending}>{pending ? 'Creating…' : 'Create period'}</button>
      {error && <span className="form-error">{error}</span>}
    </form>
  );
}
