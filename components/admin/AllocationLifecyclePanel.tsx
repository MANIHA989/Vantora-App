'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  pauseAllocation,
  resumeAllocation,
  getSettlementReadiness,
  approvePrincipalReturn,
  cancelPrincipalReturn,
  confirmPrincipalReturnPayment,
  correctPrincipalReturn,
  closeAllocation,
  forceCloseAllocation,
} from '@/app/admin/trading/actions';

type Readiness = {
  ready: boolean;
  blockers?: string[];
  open_principal_return_id?: string | null;
  outstanding_principal_cents?: number;
  cap_cents?: number;
  max_profit_cents?: number;
  remaining_profit_headroom_cents?: number;
};

function usd(cents: number | null | undefined) {
  return `$${((cents ?? 0) / 100).toFixed(2)}`;
}

export default function AllocationLifecyclePanel({
  allocationId,
  status,
  outstandingPrincipalCents,
  openReturn,
}: {
  allocationId: string;
  status: 'active' | 'paused' | 'capped' | 'closed';
  outstandingPrincipalCents: number;
  openReturn: { id: string; requestedAmountCents: number } | null;
}) {
  const router = useRouter();
  const [pending, startPending] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [checkingReadiness, setCheckingReadiness] = useState(false);

  const [showPauseReason, setShowPauseReason] = useState(false);
  const [showApprove, setShowApprove] = useState(false);
  const [showConfirmPayment, setShowConfirmPayment] = useState(false);
  const [showCorrect, setShowCorrect] = useState<string | null>(null);
  const [showClose, setShowClose] = useState(false);
  const [showForceClose, setShowForceClose] = useState(false);

  // Stable per-attempt idempotency keys: generated fresh each time a form
  // is opened, and reused across repeated submits of that SAME open form
  // (a double-click, or a browser/network retry of the same submission)
  // so the RPC's own idempotency-key replay logic actually has something
  // to match against. Opening the form again (a genuinely new approval or
  // payment-confirmation attempt) gets a new key, as it should.
  const [approveKey, setApproveKey] = useState<string | null>(null);
  const [confirmPaymentKey, setConfirmPaymentKey] = useState<string | null>(null);

  function run(fn: () => Promise<{ ok: boolean; error?: string }>) {
    setError(null);
    startPending(async () => {
      const res = await fn();
      if (!res.ok) setError(res.error ?? 'Action failed.');
      else {
        setShowPauseReason(false);
        setShowApprove(false);
        setShowConfirmPayment(false);
        setShowCorrect(null);
        setShowClose(false);
        setShowForceClose(false);
        router.refresh();
      }
    });
  }

  async function checkReadiness() {
    setCheckingReadiness(true);
    setError(null);
    const res = await getSettlementReadiness(allocationId);
    setCheckingReadiness(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setReadiness(res.data as Readiness);
  }

  const isClosed = status === 'closed';

  return (
    <div style={{ marginBottom: 28 }}>
      <h2 style={{ fontSize: 18, marginBottom: 10 }}>Lifecycle</h2>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
        <button className="btn btn-line" type="button" onClick={checkReadiness} disabled={checkingReadiness || isClosed}>
          {checkingReadiness ? 'Checking…' : 'Check settlement readiness'}
        </button>

        {!isClosed && status !== 'paused' && (
          <button className="btn btn-line" type="button" onClick={() => setShowPauseReason(true)} disabled={pending}>
            Pause allocation
          </button>
        )}
        {status === 'paused' && (
          <button
            className="btn btn-line"
            type="button"
            onClick={() => run(() => resumeAllocation(allocationId, ''))}
            disabled={pending}
          >
            Resume allocation
          </button>
        )}

        {status === 'paused' && !openReturn && (
          <button
            className="btn btn-gold"
            type="button"
            onClick={() => {
              setApproveKey(crypto.randomUUID());
              setShowApprove(true);
            }}
            disabled={pending}
          >
            Approve principal return
          </button>
        )}

        {!isClosed && (
          <button className="btn btn-line" type="button" onClick={() => setShowClose(true)} disabled={pending}>
            Close (normal)
          </button>
        )}
        {!isClosed && (
          <button className="btn btn-line" type="button" style={{ borderColor: '#FF8A8A', color: '#FF8A8A' }} onClick={() => setShowForceClose(true)} disabled={pending}>
            Force-close (exceptional)
          </button>
        )}
      </div>

      {readiness && (
        <div className="confirm-box" style={{ marginBottom: 14 }}>
          <p>
            <b>Settlement readiness:</b>{' '}
            <span className={`badge badge-${readiness.ready ? 'confirmed' : 'pending_payment'}`}>
              {readiness.ready ? 'Ready' : 'Not ready'}
            </span>
          </p>
          {!readiness.ready && readiness.blockers && readiness.blockers.length > 0 && (
            <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
              {readiness.blockers.map((b, i) => (
                <li key={i}>{b}</li>
              ))}
            </ul>
          )}
          <p className="small">
            Outstanding principal: {usd(readiness.outstanding_principal_cents)} · Remaining profit headroom:{' '}
            {usd(readiness.remaining_profit_headroom_cents)} of {usd(readiness.max_profit_cents)} (lifetime cap {usd(readiness.cap_cents)})
          </p>
        </div>
      )}

      {showPauseReason && (
        <form
          className="form"
          style={{ maxWidth: 460, marginBottom: 14 }}
          action={(fd) => run(() => pauseAllocation(allocationId, String(fd.get('reason') || '')))}
        >
          <div className="field">
            <label htmlFor="pause-reason">Reason for pausing (optional)</label>
            <input id="pause-reason" name="reason" placeholder="e.g. preparing for member's requested withdrawal" />
          </div>
          <div className="btns">
            <button className="btn btn-gold" type="submit" disabled={pending}>Pause</button>
            <button type="button" className="btn btn-line" onClick={() => setShowPauseReason(false)} disabled={pending}>Cancel</button>
          </div>
        </form>
      )}

      {showApprove && (
        <form
          className="form"
          style={{ maxWidth: 460, marginBottom: 14 }}
          action={(fd) =>
            run(() =>
              approvePrincipalReturn(
                allocationId,
                String(fd.get('amount_usd') || ''),
                String(fd.get('reason') || ''),
                approveKey ?? undefined,
              ),
            )
          }
        >
          <p className="small">Outstanding principal: {usd(outstandingPrincipalCents)}. Approving does not move funds or credit the member's wallet balance - it only records that an off-platform payment should follow.</p>
          <div className="field">
            <label htmlFor="approve-amount">Amount to approve (USD)</label>
            <input id="approve-amount" name="amount_usd" type="number" step="0.01" min="0.01" required />
          </div>
          <div className="field">
            <label htmlFor="approve-reason">Reason</label>
            <input id="approve-reason" name="reason" placeholder="e.g. member requested full principal return" required />
          </div>
          <div className="btns">
            <button className="btn btn-gold" type="submit" disabled={pending}>Approve</button>
            <button type="button" className="btn btn-line" onClick={() => setShowApprove(false)} disabled={pending}>Cancel</button>
          </div>
        </form>
      )}

      {openReturn && (
        <div className="confirm-box" style={{ marginBottom: 14 }}>
          <p>
            <b>Open return pending payment:</b> {usd(openReturn.requestedAmountCents)}
          </p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button
              className="btn btn-gold"
              type="button"
              onClick={() => {
                setConfirmPaymentKey(crypto.randomUUID());
                setShowConfirmPayment(true);
              }}
              disabled={pending}
            >
              Record confirmed payment
            </button>
            <button
              className="btn btn-line"
              type="button"
              onClick={() => {
                const reason = window.prompt('Reason for cancelling this pending return:');
                if (reason) run(() => cancelPrincipalReturn(openReturn.id, allocationId, reason));
              }}
              disabled={pending}
            >
              Cancel this approval
            </button>
          </div>
          {showConfirmPayment && (
            <form
              className="form"
              style={{ maxWidth: 440, marginTop: 10 }}
              action={(fd) =>
                run(() =>
                  confirmPrincipalReturnPayment(
                    openReturn.id,
                    allocationId,
                    String(fd.get('amount_usd') || ''),
                    String(fd.get('currency') || 'USDT'),
                    String(fd.get('reference') || ''),
                    confirmPaymentKey ?? undefined,
                  ),
                )
              }
            >
              <p className="small">
                Only record this <b>after</b> verifying the actual USDT transfer yourself. This does not send
                cryptocurrency or create a withdrawal - it only records a payment you have already made and verified
                off-platform. Partial payments are supported; the approval stays open until the full approved amount
                is confirmed.
              </p>
              <div className="field">
                <label htmlFor="pay-amount">Amount paid (USD)</label>
                <input id="pay-amount" name="amount_usd" type="number" step="0.01" min="0.01" required />
              </div>
              <div className="field">
                <label htmlFor="pay-currency">Currency</label>
                <input id="pay-currency" name="currency" defaultValue="USDT" />
              </div>
              <div className="field">
                <label htmlFor="pay-ref">Transfer reference (tx hash or statement line)</label>
                <input id="pay-ref" name="reference" required />
              </div>
              <div className="btns">
                <button className="btn btn-gold" type="submit" disabled={pending}>Confirm payment</button>
                <button type="button" className="btn btn-line" onClick={() => setShowConfirmPayment(false)} disabled={pending}>Cancel</button>
              </div>
            </form>
          )}
        </div>
      )}

      {showClose && (
        <div className="confirm-box" style={{ marginBottom: 14 }}>
          <p>Normal closure requires the allocation to be settlement-ready with zero outstanding principal. Enter a reason to confirm.</p>
          <form className="form" action={(fd) => run(() => closeAllocation(allocationId, String(fd.get('reason') || '')))}>
            <div className="field">
              <label htmlFor="close-reason">Reason</label>
              <input id="close-reason" name="reason" required />
            </div>
            <div className="btns">
              <button className="btn btn-gold" type="submit" disabled={pending}>Confirm normal closure</button>
              <button type="button" className="btn btn-line" onClick={() => setShowClose(false)} disabled={pending}>Cancel</button>
            </div>
          </form>
        </div>
      )}

      {showForceClose && (
        <div className="confirm-box danger" style={{ marginBottom: 14 }}>
          <p>
            <b>Exceptional force-close.</b> This does NOT require settlement readiness or zero outstanding principal.
            If there is outstanding principal ({usd(outstandingPrincipalCents)}), it will be permanently recorded as
            a liability in this closure's audit snapshot - it is never silently written off. Use this only for
            exceptional circumstances.
          </p>
          <form className="form" action={(fd) => run(() => forceCloseAllocation(allocationId, String(fd.get('reason') || '')))}>
            <div className="field">
              <label htmlFor="force-reason">Reason (mandatory)</label>
              <input id="force-reason" name="reason" required />
            </div>
            <div className="btns">
              <button className="btn btn-gold" type="submit" style={{ background: '#FF8A8A', color: '#fff' }} disabled={pending}>
                I understand - force-close this allocation
              </button>
              <button type="button" className="btn btn-line" onClick={() => setShowForceClose(false)} disabled={pending}>Cancel</button>
            </div>
          </form>
        </div>
      )}

      {error && <p className="form-error">{error}</p>}

      <CorrectionTrigger allocationId={allocationId} run={run} pending={pending} />
    </div>
  );
}

function CorrectionTrigger({
  allocationId,
  run,
  pending,
}: {
  allocationId: string;
  run: (fn: () => Promise<{ ok: boolean; error?: string }>) => void;
  pending: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button className="btn btn-line" type="button" style={{ marginTop: 6 }} onClick={() => setOpen(true)}>
        Correct a confirmed payment…
      </button>
    );
  }
  return (
    <form
      className="form"
      style={{ maxWidth: 460, marginTop: 10 }}
      action={(fd) =>
        run(() =>
          correctPrincipalReturn(
            String(fd.get('payment_id') || ''),
            allocationId,
            String(fd.get('correction_usd') || ''),
            String(fd.get('reason') || ''),
          ),
        )
      }
    >
      <p className="small">
        A confirmed payment is append-only and never edited in place. This adjusts this allocation&apos;s returned-principal
        total by a signed correction amount, fully audited - use a negative amount to reduce, a positive amount to add
        back. Find the payment id from the table below.
      </p>
      <div className="field">
        <label htmlFor="correct-payment-id">Payment id</label>
        <input id="correct-payment-id" name="payment_id" required />
      </div>
      <div className="field">
        <label htmlFor="correct-amount">Correction amount (USD, signed)</label>
        <input id="correct-amount" name="correction_usd" type="number" step="0.01" required />
      </div>
      <div className="field">
        <label htmlFor="correct-reason">Reason (mandatory)</label>
        <input id="correct-reason" name="reason" required />
      </div>
      <div className="btns">
        <button className="btn btn-gold" type="submit" disabled={pending}>Apply correction</button>
        <button type="button" className="btn btn-line" onClick={() => setOpen(false)} disabled={pending}>Cancel</button>
      </div>
    </form>
  );
}
