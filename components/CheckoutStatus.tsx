'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { checkPaymentStatus } from '@/app/checkout/actions';

// Checks whether the order has been paid yet. On a live domain the
// NOWPayments webhook normally updates this automatically within a minute
// or two of payment; this button is here as a manual nudge, and is the only
// way this updates while testing on localhost (NOWPayments can't reach it).
export default function CheckoutStatus({
  orderId,
  initialStatus,
}: {
  orderId: string;
  initialStatus: string;
}) {
  const router = useRouter();
  const [status, setStatus] = useState(initialStatus);
  const [checking, startChecking] = useTransition();
  const [error, setError] = useState<string | null>(null);

  if (status !== 'pending') return null;

  function check() {
    setError(null);
    startChecking(async () => {
      const res = await checkPaymentStatus(orderId);
      if (!res.ok) {
        setError(res.error ?? 'Something went wrong.');
        return;
      }
      if (res.status !== 'pending') {
        setStatus(res.status);
        router.refresh();
      }
    });
  }

  return (
    <div className="checkout-waiting-box">
      <p className="checkout-waiting">
        <span className="spinner" aria-hidden="true" /> Waiting for payment…
      </p>
      <button type="button" className="btn btn-outline" onClick={check} disabled={checking}>
        {checking ? 'Checking…' : "I've sent the payment - check now"}
      </button>
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}
