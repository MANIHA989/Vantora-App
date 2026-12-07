'use client';

import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { postSignal } from '@/app/admin/signals/actions';

export default function PostSignalForm() {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [pending, startPending] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function submit(formData: FormData) {
    setError(null);
    startPending(async () => {
      const res = await postSignal(formData);
      if (!res.ok) setError(res.error ?? 'Failed');
      else {
        formRef.current?.reset();
        router.refresh();
      }
    });
  }

  return (
    <form ref={formRef} action={submit} className="form" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: 12, marginBottom: 24 }}>
      <div className="field" style={{ maxWidth: 120 }}>
        <label htmlFor="pair">Pair</label>
        <input id="pair" name="pair" placeholder="BTC/USDT" required />
      </div>
      <div className="field" style={{ maxWidth: 120 }}>
        <label htmlFor="direction">Direction</label>
        <select id="direction" name="direction" required>
          <option value="long">Long</option>
          <option value="short">Short</option>
        </select>
      </div>
      <div className="field" style={{ maxWidth: 130 }}>
        <label htmlFor="entry">Entry</label>
        <input id="entry" name="entry" placeholder="43,200" required />
      </div>
      <div className="field" style={{ maxWidth: 130 }}>
        <label htmlFor="stop_loss">Stop-loss</label>
        <input id="stop_loss" name="stop_loss" placeholder="42,000" required />
      </div>
      <div className="field" style={{ maxWidth: 130 }}>
        <label htmlFor="target">Target</label>
        <input id="target" name="target" placeholder="45,500" required />
      </div>
      <div className="field" style={{ flex: '1 1 200px' }}>
        <label htmlFor="notes">Notes (optional)</label>
        <input id="notes" name="notes" placeholder="Reasoning for the trade" />
      </div>
      <button className="btn btn-primary" type="submit" disabled={pending}>{pending ? 'Posting…' : 'Post signal'}</button>
      {error && <span className="form-error">{error}</span>}
    </form>
  );
}
