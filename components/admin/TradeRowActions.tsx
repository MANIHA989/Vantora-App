'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { submitTradeEvidence, verifyTrade, rejectTrade } from '@/app/admin/trading/actions';

type Props = {
  tradeId: string;
  status: 'unverified' | 'verified' | 'rejected';
  hasEvidence: boolean;
};

export default function TradeRowActions({ tradeId, status, hasEvidence }: Props) {
  const router = useRouter();
  const [pending, startPending] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'none' | 'evidence' | 'reject'>('none');
  const [source, setSource] = useState('manual');
  const [reference, setReference] = useState('');
  const [reason, setReason] = useState('');

  if (status !== 'unverified') {
    return <span className="small">No further action</span>;
  }

  function addEvidence() {
    setError(null);
    startPending(async () => {
      const res = await submitTradeEvidence(tradeId, source, reference);
      if (!res.ok) setError(res.error);
      else {
        setMode('none');
        setReference('');
        router.refresh();
      }
    });
  }

  function verify() {
    if (!confirm('Verify this trade? Verifying attests that you reviewed the submitted evidence yourself - it is not an independent exchange confirmation unless the evidence source is exchange_api.')) return;
    setError(null);
    startPending(async () => {
      const res = await verifyTrade(tradeId);
      if (!res.ok) setError(res.error);
      else router.refresh();
    });
  }

  function reject() {
    setError(null);
    startPending(async () => {
      const res = await rejectTrade(tradeId, reason);
      if (!res.ok) setError(res.error);
      else {
        setMode('none');
        setReason('');
        router.refresh();
      }
    });
  }

  if (mode === 'evidence') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 220 }}>
        <select value={source} onChange={(e) => setSource(e.target.value)} style={{ fontSize: 12 }}>
          <option value="manual">Manual (statement / ID)</option>
          <option value="exchange_api">Exchange API</option>
          <option value="csv_import">CSV import</option>
        </select>
        <input placeholder="Reference (trade ID, statement line)" value={reference} onChange={(e) => setReference(e.target.value)} style={{ fontSize: 12 }} />
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" className="btn btn-gold" onClick={addEvidence} disabled={pending}>Submit</button>
          <button type="button" className="btn btn-line" onClick={() => setMode('none')} disabled={pending}>Cancel</button>
        </div>
        {error && <span className="form-error">{error}</span>}
      </div>
    );
  }

  if (mode === 'reject') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 220 }}>
        <input placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} style={{ fontSize: 12 }} />
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" className="btn btn-line" onClick={reject} disabled={pending || !reason.trim()} style={{ color: '#FF8A8A', borderColor: '#FF8A8A' }}>Confirm reject</button>
          <button type="button" className="btn btn-line" onClick={() => setMode('none')} disabled={pending}>Cancel</button>
        </div>
        {error && <span className="form-error">{error}</span>}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      <button type="button" className="btn btn-line" onClick={() => setMode('evidence')} disabled={pending}>Add evidence</button>
      <button type="button" className="btn btn-gold" onClick={verify} disabled={pending || !hasEvidence} title={hasEvidence ? undefined : 'Submit evidence first'}>Verify</button>
      <button type="button" className="btn btn-line" onClick={() => setMode('reject')} disabled={pending} style={{ color: '#FF8A8A', borderColor: '#FF8A8A' }}>Reject</button>
      {error && <span className="form-error">{error}</span>}
    </div>
  );
}
