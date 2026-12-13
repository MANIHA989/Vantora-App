'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { openPeriod } from '@/app/admin/trading/actions';

export default function PnlPeriodForm() {
  const router = useRouter();
  const [pending, startPending] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  function submit(formData: FormData) {
    setError(null);
    startPending(async () => {
      const res = await openPeriod(formData);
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
        + Open new period
      </button>
    );
  }

  return (
    <form action={submit} className="form" style={{ maxWidth: 480, marginBottom: 28 }}>
      <div className="field">
        <label htmlFor="period_start">Period start</label>
        <input id="period_start" name="period_start" type="datetime-local" required />
      </div>
      <div className="field">
        <label htmlFor="period_end">Period end</label>
        <input id="period_end" name="period_end" type="datetime-local" required />
      </div>
      <div className="btns">
        <button className="btn btn-gold" type="submit" disabled={pending}>{pending ? 'Opening…' : 'Open period'}</button>
        <button type="button" className="btn btn-line" onClick={() => setOpen(false)} disabled={pending}>Cancel</button>
      </div>
      {error && <span className="form-error">{error}</span>}
    </form>
  );
}
