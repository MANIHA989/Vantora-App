'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { runRankEvaluation } from '@/app/admin/pools/actions';

export default function RankRunner() {
  const router = useRouter();
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [pending, startPending] = useTransition();
  const [result, setResult] = useState<string | null>(null);

  function run() {
    setResult(null);
    startPending(async () => {
      const res = await runRankEvaluation(`${month}-01`);
      if (!res.ok) setResult(res.error ?? 'Failed');
      else setResult(`Awarded ${res.awarded} new rank reward(s) for ${month}.`);
      router.refresh();
    });
  }

  return (
    <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
      <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
      <button type="button" className="btn btn-outline" onClick={run} disabled={pending}>
        {pending ? 'Checking…' : 'Check & award ranks for this month'}
      </button>
      {result && <span className="small">{result}</span>}
    </div>
  );
}
