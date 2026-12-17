'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { approveWithdrawal, markWithdrawalSent, rejectWithdrawal } from '@/app/admin/withdrawals/actions';

export default function WithdrawalRow({ id, status }: { id: string; status: string }) {
  const router = useRouter();
  const [pending, startPending] = useTransition();
  const [showSendForm, setShowSendForm] = useState(false);
  const [showRejectForm, setShowRejectForm] = useState(false);
  const [txHash, setTxHash] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  function approve() {
    setError(null);
    startPending(async () => {
      const res = await approveWithdrawal(id);
      if (!res.ok) setError(res.error ?? 'Could not approve. Please try again.');
      else router.refresh();
    });
  }

  function send() {
    setError(null);
    startPending(async () => {
      const res = await markWithdrawalSent(id, txHash);
      if (!res.ok) setError(res.error ?? 'Failed');
      else router.refresh();
    });
  }

  function reject() {
    setError(null);
    startPending(async () => {
      const res = await rejectWithdrawal(id, reason);
      if (!res.ok) setError(res.error ?? 'Failed');
      else router.refresh();
    });
  }

  if (showSendForm) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 200 }}>
        <input placeholder="Transaction hash" value={txHash} onChange={(e) => setTxHash(e.target.value)} style={{ fontSize: 12 }} />
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" className="btn btn-gold" onClick={send} disabled={pending}>{pending ? 'Confirming…' : 'Confirm sent'}</button>
          <button type="button" className="btn btn-outline" onClick={() => setShowSendForm(false)}>Cancel</button>
        </div>
        {error && <span className="form-error">{error}</span>}
      </div>
    );
  }

  if (showRejectForm) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 200 }}>
        <input placeholder="Reason (shown to member)" value={reason} onChange={(e) => setReason(e.target.value)} style={{ fontSize: 12 }} />
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" className="btn btn-outline" onClick={reject} disabled={pending} style={{ color: '#A11D1D' }}>{pending ? 'Rejecting…' : 'Confirm reject'}</button>
          <button type="button" className="btn btn-outline" onClick={() => setShowRejectForm(false)}>Cancel</button>
        </div>
        {error && <span className="form-error">{error}</span>}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {status === 'requested' && (
          <button type="button" className="btn btn-outline" onClick={approve} disabled={pending}>
            {pending ? 'Approving…' : 'Approve'}
          </button>
        )}
        <button type="button" className="btn btn-gold" onClick={() => setShowSendForm(true)} disabled={pending}>Mark sent</button>
        <button type="button" className="btn btn-outline" onClick={() => setShowRejectForm(true)} disabled={pending} style={{ color: '#A11D1D' }}>Reject</button>
      </div>
      {error && <span className="form-error">{error}</span>}
    </div>
  );
}
