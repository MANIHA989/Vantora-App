// F-9: thin client-side wrapper around the public.log_system_event() RPC
// (migration supabase/migrations/20261214_16_system_events.sql, NOT yet
// applied to production - see that file's header).
//
// Design rules this helper exists to enforce:
//  - Logging a failure must never itself throw or break the caller's real
//    operation (a payment confirmation, a withdrawal, a cron run). Every
//    call here is fire-and-forget: errors from the RPC call itself are
//    caught and silently dropped, exactly like the commission-release
//    pattern it replaces, but now at least the attempt is centralized.
//  - `context` must stay small and structured. Callers must never pass a
//    password, token, API key, secret key, full card/payment credential,
//    or other sensitive personal information in it - this file does not
//    (and cannot) scan for that, so the discipline is the caller's.
//  - Do not call this for routine successful requests. Only for the
//    actionable categories the underlying table's CHECK constraint
//    allows (see migration).

import type { SupabaseClient } from '@supabase/supabase-js';

export type SystemEventCategory =
  | 'payment_webhook_failure'
  | 'payment_verification_mismatch'
  | 'withdrawal_failure'
  | 'commission_release_failure'
  | 'trading_rpc_failure'
  | 'rate_limit_failure'
  | 'auth_anomaly'
  | 'background_job_failure'
  | 'background_job_success';

export type SystemEventSeverity = 'info' | 'warning' | 'error' | 'critical';

export async function logSystemEvent(
  client: SupabaseClient,
  category: SystemEventCategory,
  message: string,
  options?: {
    severity?: SystemEventSeverity;
    context?: Record<string, unknown>;
    correlationId?: string;
  }
): Promise<void> {
  try {
    await client.rpc('log_system_event', {
      p_category: category,
      p_severity: options?.severity ?? 'error',
      p_message: message,
      p_context: options?.context ?? null,
      p_correlation_id: options?.correlationId ?? null,
    });
  } catch {
    // Never let a logging failure propagate - see file header.
  }
}
