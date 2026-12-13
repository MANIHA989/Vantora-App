'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { createAllocation } from '@/app/admin/trading/actions';

export default function AllocationForm() {
  const router = useRouter();
  const [pending, startPending] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  function submit(formData: FormData) {
    setError(null);
    startPending(async () => {
      const res = await createAllocation(formData);
      if (!res.ok) setError(res.error);
      else {
        setOpen(false);
        router.refresh();
      }
    });
  }

  if (!open) {
    return (
      <button type="button" className="btn btn-navy" onClick={() => setOpen(true)} style={{ marginBottom: 20 }}>
        + New allocation
      </button>
    );
  }

  return (
    <form action={submit} className="form" style={{ maxWidth: 480, marginBottom: 28 }}>
      <div className="field">
        <label htmlFor="member">Member (email or referral code)</label>
        <input id="member" name="member" placeholder="member@example.com" required />
      </div>
      <div className="field">
        <label htmlFor="principal_usd">Principal (USD)</label>
        <input id="principal_usd" name="principal_usd" type="number" step="0.01" min="0.01" required />
      </div>
      <div className="field">
        <label htmlFor="effective_from">Effective from (optional, defaults to now)</label>
        <input id="effective_from" name="effective_from" type="datetime-local" />
      </div>
      <div className="field">
        <label htmlFor="note">Note (optional)</label>
        <input id="note" name="note" placeholder="e.g. confirmed off-platform deposit, ref #..." />
      </div>
      <div className="btns">
        <button className="btn btn-gold" type="submit" disabled={pending}>{pending ? 'Creating…' : 'Create allocation'}</button>
        <button type="button" className="btn btn-line" onClick={() => setOpen(false)} disabled={pending}>Cancel</button>
      </div>
      {error && <span className="form-error">{error}</span>}
    </form>
  );
}
