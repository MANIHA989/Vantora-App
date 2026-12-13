'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { adminRecheckPaymentReview, adminRejectPaymentReview } from '@/app/admin/orders/actions';

export default function PaymentReviewRow({ id }: { id: number }) {
  const router = useRouter();
  const [pending, startPending] = useTransition();
  const [showRejectForm, setShowRejectForm] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function recheck() {
    setError(null);
    setNotice(null);
    startPending(async () => {
      const res = await adminRecheckPaymentReview(id);
      if (!res.ok) setError(res.error ?? 'Failed');
      else if (!res.granted) setNotice('Still does not match - left in review.');
      else router.refresh();
    });
  }

  function reject() {
    setError(null);
    startPending(async () => {
      const res = await adminRejectPaymentReview(id, reason);
      if (!res.ok) setError(res.error ?? 'Failed');
      else router.refresh();
    });
  }

  if (showRejectForm) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 220 }}>
        <input placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} style={{ fontSize: 12 }} />
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" className="btn btn-outline" onClick={reject} disabled={pending} style={{ color: '#A11D1D' }}>Confirm reject</button>
          <button type="button" className="btn btn-outline" onClick={() => setShowRejectForm(false)}>Cancel</button>
        </div>
        {error && <span className="form-error">{error}</span>}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-gold" onClick={recheck} disabled={pending}>Recheck with provider</button>
        <button type="button" className="btn btn-outline" onClick={() => setShowRejectForm(true)} disabled={pending} style={{ color: '#A11D1D' }}>Reject</button>
      </div>
      {error && <span className="form-error">{error}</span>}
      {notice && <span className="muted" style={{ fontSize: 12 }}>{notice}</span>}
    </div>
  );
}
