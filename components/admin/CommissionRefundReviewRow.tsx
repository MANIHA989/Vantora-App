'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { recordCommissionRefundReview } from '@/app/admin/orders/actions';

export default function CommissionRefundReviewRow({ id }: { id: number }) {
  const router = useRouter();
  const [pending, startPending] = useTransition();
  const [showForm, setShowForm] = useState(false);
  const [decision, setDecision] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  function submit() {
    setError(null);
    startPending(async () => {
      const res = await recordCommissionRefundReview(id, decision, reason);
      if (!res.ok) setError(res.error ?? 'Failed');
      else router.refresh();
    });
  }

  if (!showForm) {
    return (
      <button type="button" className="btn btn-gold" onClick={() => setShowForm(true)}>
        Record decision
      </button>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 240 }}>
      <input
        placeholder="Decision (e.g. waived, recovery pursued separately)"
        value={decision}
        onChange={(e) => setDecision(e.target.value)}
        style={{ fontSize: 12 }}
      />
      <input
        placeholder="Reason (required)"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        style={{ fontSize: 12 }}
      />
      <div style={{ display: 'flex', gap: 6 }}>
        <button type="button" className="btn btn-gold" onClick={submit} disabled={pending}>
          Confirm
        </button>
        <button type="button" className="btn btn-outline" onClick={() => setShowForm(false)} disabled={pending}>
          Cancel
        </button>
      </div>
      <span className="muted" style={{ fontSize: 11 }}>
        This only records a decision - it never changes the member&apos;s balance or any ledger/commission record.
      </span>
      {error && <span className="form-error">{error}</span>}
    </div>
  );
}
