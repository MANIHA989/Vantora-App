'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { recordTrade } from '@/app/admin/trading/actions';

export default function TradeForm() {
  const router = useRouter();
  const [pending, startPending] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  function submit(formData: FormData) {
    setError(null);
    startPending(async () => {
      const res = await recordTrade(formData);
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
        + Record trade
      </button>
    );
  }

  return (
    <form action={submit} className="form" style={{ maxWidth: 480, marginBottom: 28 }}>
      <div className="field">
        <label htmlFor="symbol">Symbol</label>
        <input id="symbol" name="symbol" placeholder="BTC/USDT" required />
      </div>
      <div className="field">
        <label htmlFor="side">Side</label>
        <select id="side" name="side" required defaultValue="">
          <option value="" disabled>Choose one</option>
          <option value="long">Long</option>
          <option value="short">Short</option>
        </select>
      </div>
      <div className="field">
        <label htmlFor="opened_at">Opened at</label>
        <input id="opened_at" name="opened_at" type="datetime-local" required />
      </div>
      <div className="field">
        <label htmlFor="closed_at">Closed at (leave blank if still open)</label>
        <input id="closed_at" name="closed_at" type="datetime-local" />
      </div>
      <div className="field">
        <label htmlFor="realized_pnl_usd">Realized P&amp;L (USD, negative for a loss)</label>
        <input id="realized_pnl_usd" name="realized_pnl_usd" type="number" step="0.01" required />
      </div>
      <div className="field">
        <label htmlFor="notes">Notes (optional)</label>
        <input id="notes" name="notes" />
      </div>
      <div className="btns">
        <button className="btn btn-gold" type="submit" disabled={pending}>{pending ? 'Recording…' : 'Record trade'}</button>
        <button type="button" className="btn btn-line" onClick={() => setOpen(false)} disabled={pending}>Cancel</button>
      </div>
      {error && <span className="form-error">{error}</span>}
    </form>
  );
}
