'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { previewPeriod, postPeriod, reversePeriod } from '@/app/admin/trading/actions';

type Preview = {
  totalPnlCents: number;
  eligibleAllocations: number;
  totalPrincipalCents: number;
  claimableTrades: number;
};

function usd(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

export function DraftPeriodActions({ periodId }: { periodId: string }) {
  const router = useRouter();
  const [pending, startPending] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirming, setConfirming] = useState(false);

  function loadPreview() {
    setError(null);
    startPending(async () => {
      const res = await previewPeriod(periodId);
      if (!res.ok) setError(res.error);
      else setPreview(res.data ?? null);
    });
  }

  function post() {
    setError(null);
    startPending(async () => {
      const res = await postPeriod(periodId);
      if (!res.ok) setError(res.error);
      else {
        setConfirming(false);
        setPreview(null);
        router.refresh();
      }
    });
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 220 }}>
      {!preview && !confirming && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-line" onClick={loadPreview} disabled={pending}>Preview</button>
          <button type="button" className="btn btn-gold" onClick={() => setConfirming(true)} disabled={pending}>Post</button>
        </div>
      )}

      {preview && !confirming && (
        <div className="small" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span>Estimated net P&amp;L: <b>{usd(preview.totalPnlCents)}</b></span>
          <span>{preview.claimableTrades} claimable trade(s), {preview.eligibleAllocations} eligible allocation(s)</span>
          <span>Total eligible principal: {usd(preview.totalPrincipalCents)}</span>
          <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
            <button type="button" className="btn btn-gold" onClick={() => setConfirming(true)} disabled={pending}>Post this period</button>
            <button type="button" className="btn btn-line" onClick={() => setPreview(null)} disabled={pending}>Dismiss</button>
          </div>
        </div>
      )}

      {confirming && (
        <div className="confirm-box">
          <p><b>Posting is a sensitive financial operation.</b> It will credit (or debit) every eligible allocation and cannot be undone except by reversing the whole period.</p>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="btn btn-gold" onClick={post} disabled={pending}>{pending ? 'Posting…' : 'Yes, post this period'}</button>
            <button type="button" className="btn btn-line" onClick={() => setConfirming(false)} disabled={pending}>Cancel</button>
          </div>
        </div>
      )}

      {error && <span className="form-error">{error}</span>}
    </div>
  );
}

export function PostedPeriodActions({ periodId }: { periodId: string }) {
  const router = useRouter();
  const [pending, startPending] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'none' | 'form'>('none');
  const [reason, setReason] = useState('');

  function reverse() {
    setError(null);
    startPending(async () => {
      const res = await reversePeriod(periodId, reason);
      if (!res.ok) setError(res.error);
      else {
        setMode('none');
        setReason('');
        router.refresh();
      }
    });
  }

  if (mode === 'none') {
    return (
      <button type="button" className="btn btn-line" style={{ color: '#FF8A8A', borderColor: '#FF8A8A' }} onClick={() => setMode('form')}>
        Reverse
      </button>
    );
  }

  return (
    <div className="confirm-box danger">
      <p><b>Reversing is a sensitive financial operation.</b> It undoes every credit this period produced, exactly, and frees its trades for a corrected replacement period. A reason is required.</p>
      <input placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <div style={{ display: 'flex', gap: 6 }}>
        <button type="button" className="btn btn-line" style={{ color: '#FF8A8A', borderColor: '#FF8A8A' }} onClick={reverse} disabled={pending || !reason.trim()}>
          {pending ? 'Reversing…' : 'Yes, reverse this period'}
        </button>
        <button type="button" className="btn btn-line" onClick={() => setMode('none')} disabled={pending}>Cancel</button>
      </div>
      {error && <span className="form-error">{error}</span>}
    </div>
  );
}
