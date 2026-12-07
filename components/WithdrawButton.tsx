'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { requestWithdrawal } from '@/app/dashboard/withdrawals/actions';

export default function WithdrawButton({ disabled }: { disabled: boolean }) {
  const router = useRouter();
  const [pending, startPending] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  function submit() {
    setError(null);
    startPending(async () => {
      const res = await requestWithdrawal();
      if (!res.ok) setError(res.error ?? 'Something went wrong.');
      else {
        setDone(true);
        router.refresh();
      }
    });
  }

  if (done) return <p style={{ color: '#2E7D4F', fontWeight: 600 }}>Withdrawal requested - awaiting admin review.</p>;

  return (
    <div>
      <button type="button" className="btn btn-primary" onClick={submit} disabled={disabled || pending}>
        {pending ? 'Submitting…' : 'Request withdrawal'}
      </button>
      {error && <p className="form-error" style={{ marginTop: 10 }}>{error}</p>}
    </div>
  );
}
