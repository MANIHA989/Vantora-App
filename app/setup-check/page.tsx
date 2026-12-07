// Open http://localhost:3000/setup-check after setup to confirm that the app
// can reach Supabase and that the tables and course content are loaded.
// Delete this page before launch.
import { createClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

type Check = { label: string; ok: boolean; detail: string };

export default async function SetupCheck() {
  const checks: Check[] = [];
  const hasUrl = Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const hasKey = Boolean(process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);
  const hasSecret = Boolean(process.env.SUPABASE_SECRET_KEY);

  checks.push({ label: 'Supabase URL in .env.local', ok: hasUrl, detail: hasUrl ? 'Found' : 'Missing NEXT_PUBLIC_SUPABASE_URL' });
  checks.push({ label: 'Publishable key in .env.local', ok: hasKey, detail: hasKey ? 'Found' : 'Missing NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY' });
  checks.push({ label: 'Secret key in .env.local', ok: hasSecret, detail: hasSecret ? 'Found (not shown)' : 'Missing SUPABASE_SECRET_KEY' });

  if (hasUrl && hasKey) {
    const supabase = await createClient();

    const pk = await supabase.from('packages').select('name, price_cents').order('tier');
    checks.push({
      label: 'Packages table',
      ok: !pk.error && (pk.data?.length ?? 0) === 3,
      detail: pk.error
        ? pk.error.message
        : (pk.data ?? []).map((p) => `${p.name} $${(p.price_cents / 100).toFixed(2)}`).join(' · '),
    });

    const cat = await supabase.from('lesson_catalog').select('code', { count: 'exact', head: true });
    checks.push({
      label: 'Lesson list (34 expected)',
      ok: !cat.error && cat.count === 34,
      detail: cat.error ? cat.error.message : `${cat.count} lessons`,
    });

    const free = await supabase.from('lessons').select('code', { count: 'exact', head: true });
    checks.push({
      label: 'Locked lessons stay hidden (3 expected when logged out)',
      ok: !free.error && free.count === 3,
      detail: free.error ? free.error.message : `${free.count} lessons readable without a package`,
    });

    const ranks = await supabase.from('ranks').select('id', { count: 'exact', head: true });
    checks.push({ label: 'Ranks (11 expected)', ok: ranks.count === 11, detail: ranks.error ? ranks.error.message : `${ranks.count} ranks` });
  }

  const allOk = checks.every((c) => c.ok);

  return (
    <main className="band">
      <div className="wrap" style={{ maxWidth: 760 }}>
        <h1 style={{ fontSize: 36, marginBottom: 8 }}>Setup check</h1>
        <p className="lead" style={{ marginBottom: 24 }}>
          {allOk ? 'Everything is connected. Week 1 setup is complete.' : 'Some checks failed. Follow the README steps for the items marked ✗.'}
        </p>
        <div className="scroll">
          <table>
            <thead>
              <tr><th scope="col">Check</th><th scope="col">Result</th><th scope="col">Details</th></tr>
            </thead>
            <tbody>
              {checks.map((c) => (
                <tr key={c.label}>
                  <td>{c.label}</td>
                  <td style={{ color: c.ok ? '#2E7D4F' : '#A11D1D', fontWeight: 700 }}>{c.ok ? '✓ OK' : '✗ Fix'}</td>
                  <td className="small">{c.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="small" style={{ marginTop: 16 }}><a href="/">Back to the website</a></p>
      </div>
    </main>
  );
}
