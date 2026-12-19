import { createAdminClient } from '@/lib/supabase/admin';
import { requireAdmin, usd } from '@/lib/auth';
import PaymentReviewRow from '@/components/admin/PaymentReviewRow';
import CommissionRefundReviewRow from '@/components/admin/CommissionRefundReviewRow';

export const metadata = { title: 'Admin - Orders' };

type Row = {
  id: string;
  status: string;
  amount_cents: number;
  created_at: string;
  paid_at: string | null;
  profiles: { email: string } | null;
  packages: { name: string } | null;
};

type ReviewRow = {
  id: number;
  order_id: string;
  kind: string;
  expected_pay_amount: number | null;
  expected_pay_currency: string | null;
  observed_actually_paid: number;
  observed_pay_currency: string;
  provider_payment_status: string;
  created_at: string;
  orders: { profiles: { email: string } | null } | null;
};

// A refunded order's already-released commission, flagged for admin
// review (migration 20261218_07_refund_admin_review.sql). Never
// automatically deducted from the member's balance - see that migration
// and app/admin/orders/actions.ts for why.
type RefundReviewRow = {
  id: number;
  order_id: string;
  commission_level: number;
  amount_cents: number;
  refunded_at: string;
  member_balance_cents_at_detection: number;
  likely_still_in_balance: boolean;
  detected_at: string;
  status: 'pending_review' | 'reviewed';
  reviewed_by: string | null;
  reviewed_at: string | null;
  decision: string | null;
  reason: string | null;
  profiles: { email: string } | null;
};

export default async function AdminOrdersPage() {
  await requireAdmin('/admin/orders');
  const admin = createAdminClient();

  const { data: reviews } = await admin
    .from('payment_mismatch_reviews')
    .select(
      'id, order_id, kind, expected_pay_amount, expected_pay_currency, observed_actually_paid, observed_pay_currency, provider_payment_status, created_at, orders(profiles(email))',
    )
    .eq('status', 'pending')
    .order('created_at', { ascending: true })
    .returns<ReviewRow[]>();

  const { data: orders } = await admin
    .from('orders')
    .select('id, status, amount_cents, created_at, paid_at, profiles(email), packages(name)')
    .order('created_at', { ascending: false })
    .limit(200)
    .returns<Row[]>();

  const { data: refundReviews } = await admin
    .from('commission_refund_reviews')
    .select(
      'id, order_id, commission_level, amount_cents, refunded_at, member_balance_cents_at_detection, likely_still_in_balance, detected_at, status, reviewed_by, reviewed_at, decision, reason, profiles!commission_refund_reviews_member_id_fkey(email)',
    )
    .order('detected_at', { ascending: false })
    .limit(200)
    .returns<RefundReviewRow[]>();

  const pendingRefundReviews = (refundReviews ?? []).filter((r) => r.status === 'pending_review');
  const resolvedRefundReviews = (refundReviews ?? []).filter((r) => r.status === 'reviewed');

  return (
    <div className="dash-card">
      <h1>Orders</h1>

      <h2 style={{ fontSize: 18, marginBottom: 10 }}>Payment reviews needing action</h2>
      {!reviews || reviews.length === 0 ? (
        <p className="muted">Nothing pending.</p>
      ) : (
        <div className="scroll" style={{ marginBottom: 28 }}>
          <table>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Member</th>
                <th scope="col">Issue</th>
                <th scope="col">Expected</th>
                <th scope="col">Observed</th>
                <th scope="col">Provider status</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {reviews.map((r) => (
                <tr key={r.id}>
                  <td data-l="Date">{new Date(r.created_at).toLocaleDateString()}</td>
                  <td data-l="Member">{r.orders?.profiles?.email ?? '-'}</td>
                  <td data-l="Issue" style={{ textTransform: 'capitalize' }}>{r.kind.replace('_', ' ')}</td>
                  <td data-l="Expected">{r.expected_pay_amount ?? '-'} {r.expected_pay_currency ?? ''}</td>
                  <td data-l="Observed">{r.observed_actually_paid} {r.observed_pay_currency}</td>
                  <td data-l="Provider status">{r.provider_payment_status}</td>
                  <td data-l="Action"><PaymentReviewRow id={r.id} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2 style={{ fontSize: 18, marginBottom: 10 }}>Refunded orders - already-released commissions needing review</h2>
      <p className="muted" style={{ marginTop: -4, marginBottom: 10, fontSize: 13 }}>
        These commissions were already available (not clawed back) when their order was refunded. Policy: still-pending
        commissions are reversed automatically; these are not - recording a decision below never changes the member&apos;s
        balance or ledger.
      </p>
      {pendingRefundReviews.length === 0 ? (
        <p className="muted">Nothing pending.</p>
      ) : (
        <div className="scroll" style={{ marginBottom: 28 }}>
          <table>
            <thead>
              <tr>
                <th scope="col">Refunded</th>
                <th scope="col">Member</th>
                <th scope="col">Level</th>
                <th scope="col">Amount</th>
                <th scope="col">Balance at detection</th>
                <th scope="col">Likely status</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {pendingRefundReviews.map((r) => (
                <tr key={r.id}>
                  <td data-l="Refunded">{new Date(r.refunded_at).toLocaleDateString()}</td>
                  <td data-l="Member">{r.profiles?.email ?? '-'}</td>
                  <td data-l="Level">{r.commission_level}</td>
                  <td data-l="Amount">{usd(r.amount_cents)}</td>
                  <td data-l="Balance at detection">{usd(r.member_balance_cents_at_detection)}</td>
                  <td data-l="Likely status">
                    {r.likely_still_in_balance ? (
                      <span className="badge">Still in balance (approx.)</span>
                    ) : (
                      <span className="badge" style={{ color: '#FF8A8A' }}>Likely withdrawn (approx.)</span>
                    )}
                  </td>
                  <td data-l="Action"><CommissionRefundReviewRow id={r.id} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {resolvedRefundReviews.length > 0 && (
        <details style={{ marginBottom: 28 }}>
          <summary style={{ cursor: 'pointer', fontSize: 14, marginBottom: 8 }}>
            Reviewed refund decisions ({resolvedRefundReviews.length})
          </summary>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">Refunded</th>
                  <th scope="col">Member</th>
                  <th scope="col">Amount</th>
                  <th scope="col">Decision</th>
                  <th scope="col">Reason</th>
                  <th scope="col">Reviewed</th>
                </tr>
              </thead>
              <tbody>
                {resolvedRefundReviews.map((r) => (
                  <tr key={r.id}>
                    <td data-l="Refunded">{new Date(r.refunded_at).toLocaleDateString()}</td>
                    <td data-l="Member">{r.profiles?.email ?? '-'}</td>
                    <td data-l="Amount">{usd(r.amount_cents)}</td>
                    <td data-l="Decision">{r.decision}</td>
                    <td data-l="Reason">{r.reason}</td>
                    <td data-l="Reviewed">{r.reviewed_at ? new Date(r.reviewed_at).toLocaleDateString() : '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}

      <h2 style={{ fontSize: 18, marginBottom: 10 }}>All orders</h2>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Member</th>
              <th scope="col">Package</th>
              <th scope="col">Amount</th>
              <th scope="col">Status</th>
              <th scope="col">Paid</th>
            </tr>
          </thead>
          <tbody>
            {(orders ?? []).map((o) => (
              <tr key={o.id}>
                <td data-l="Date">{new Date(o.created_at).toLocaleDateString()}</td>
                <td data-l="Member">{o.profiles?.email ?? '-'}</td>
                <td data-l="Package">{o.packages?.name ?? '-'}</td>
                <td data-l="Amount">{usd(o.amount_cents)}</td>
                <td data-l="Status"><span className={`badge badge-${o.status}`}>{o.status.replace('_', ' ')}</span></td>
                <td data-l="Paid">{o.paid_at ? new Date(o.paid_at).toLocaleDateString() : '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(!orders || orders.length === 0) && <p className="muted">No orders yet.</p>}
    </div>
  );
}
