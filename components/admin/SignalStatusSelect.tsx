'use client';

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { updateSignalStatus } from '@/app/admin/signals/actions';

export default function SignalStatusSelect({ id, status }: { id: number; status: string }) {
  const router = useRouter();
  const [pending, startPending] = useTransition();

  function change(newStatus: string) {
    startPending(async () => {
      await updateSignalStatus(id, newStatus);
      router.refresh();
    });
  }

  return (
    <select value={status} disabled={pending} onChange={(e) => change(e.target.value)} style={{ fontSize: 13, padding: '6px 8px' }}>
      <option value="open">Open</option>
      <option value="hit_target">Target hit</option>
      <option value="stopped_out">Stopped out</option>
      <option value="closed">Closed</option>
    </select>
  );
}
