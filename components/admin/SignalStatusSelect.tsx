'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { updateSignalStatus } from '@/app/admin/signals/actions';

export default function SignalStatusSelect({ id, status }: { id: number; status: string }) {
  const router = useRouter();
  const [pending, startPending] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function change(newStatus: string) {
    setError(null);
    startPending(async () => {
      const res = await updateSignalStatus(id, newStatus);
      if (!res.ok) setError(res.error ?? 'Could not update status. Please try again.');
      else router.refresh();
    });
  }

  return (
    <div>
      <select value={status} disabled={pending} onChange={(e) => change(e.target.value)} style={{ fontSize: 13, padding: '6px 8px' }}>
        <option value="open">Open</option>
        <option value="hit_target">Target hit</option>
        <option value="stopped_out">Stopped out</option>
        <option value="closed">Closed</option>
      </select>
      {error && <div className="form-error" style={{ marginTop: 4 }}>{error}</div>}
    </div>
  );
}
