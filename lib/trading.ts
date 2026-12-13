// Small, display-only helpers shared by the Member Trading Dashboard.
//
// IMPORTANT: this file does NOT reimplement any accounting logic. The
// pro-rata split, cap clamping, and rounding all happen exclusively
// inside post_trading_pnl_period() in the database (see
// supabase/migrations/20261208_01_trading_ledger.sql). The only thing
// computed here is the same cap-ceiling arithmetic the migration's own
// comments document (principal_cents * max_multiple_bp / 10000), used
// purely to render a progress bar against numbers the RPC already
// computed and stored (total_profit_credited_cents). If this arithmetic
// and the database ever disagreed, the database's own total_profit_
// credited_cents and status columns are always the source of truth -
// this helper never overrides or recomputes them, it only derives a
// "how close to the cap" percentage for display.

export type AllocationCapInfo = {
  capCents: number;
  maxProfitCents: number;
  remainingCapCents: number;
  usedPct: number;
};

export function allocationCapInfo(
  principalCents: number,
  maxMultipleBp: number,
  totalProfitCreditedCents: number,
): AllocationCapInfo {
  const capCents = Math.round((principalCents * maxMultipleBp) / 10000);
  const maxProfitCents = capCents - principalCents;
  const remainingCapCents = Math.max(maxProfitCents - totalProfitCreditedCents, 0);
  const usedPct = maxProfitCents > 0 ? Math.min(100, Math.round((totalProfitCreditedCents / maxProfitCents) * 100)) : 0;
  return { capCents, maxProfitCents, remainingCapCents, usedPct };
}

export function shortRef(id: string): string {
  return id.slice(0, 8);
}
