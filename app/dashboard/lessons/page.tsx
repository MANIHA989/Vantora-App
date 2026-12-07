import Link from 'next/link';
import { requireMember } from '@/lib/auth';

export const metadata = { title: 'My lessons' };

type Row = {
  id: number;
  code: string;
  position: number;
  title: string;
  minutes: number;
  is_free: boolean;
  module_id: number;
  module_number: number;
  module_title: string;
  tier: number;
};

export default async function LessonsPage() {
  const { supabase, user, profile } = await requireMember('/dashboard/lessons');

  const [{ data: catalog }, { data: ent }, { data: progress }] = await Promise.all([
    supabase
      .from('lesson_catalog')
      .select('*')
      .order('module_number', { ascending: true })
      .order('position', { ascending: true })
      .returns<Row[]>(),
    supabase.from('entitlements').select('tier').eq('member_id', user.id).maybeSingle<{ tier: number }>(),
    supabase.from('lesson_progress').select('lesson_id, completed_at').eq('member_id', user.id),
  ]);

  const myTier = ent?.tier ?? 0;
  const done = new Set((progress ?? []).filter((p) => p.completed_at).map((p) => p.lesson_id));

  const modules = new Map<number, { number: number; title: string; tier: number; lessons: Row[] }>();
  for (const l of catalog ?? []) {
    if (!modules.has(l.module_id)) {
      modules.set(l.module_id, { number: l.module_number, title: l.module_title, tier: l.tier, lessons: [] });
    }
    modules.get(l.module_id)!.lessons.push(l);
  }

  const totalLessons = catalog?.length ?? 0;
  const completedCount = done.size;

  return (
    <div className="dash-card">
      <h1>My lessons</h1>
      <p className="muted">
        {completedCount} of {totalLessons} lessons completed.
        {myTier === 0 && ' Buy a package to unlock the course - free lessons are marked below.'}
      </p>

      {Array.from(modules.values())
        .sort((a, b) => a.number - b.number)
        .map((mod) => (
          <section key={mod.number} className="lesson-module">
            <h2>
              Module {mod.number}: {mod.title}
            </h2>
            <ul className="lesson-list">
              {mod.lessons.map((l) => {
                const unlocked = l.is_free || profile.role === 'admin' || myTier >= l.tier;
                const complete = done.has(l.id);
                return (
                  <li key={l.id} className={unlocked ? '' : 'locked'}>
                    {unlocked ? (
                      <Link href={`/dashboard/lessons/${l.code}`}>
                        <span className="lesson-code">{l.code}</span> {l.title}
                        <span className="lesson-meta">{l.minutes} min</span>
                        {complete && <span className="lesson-check" aria-label="Completed">✓</span>}
                      </Link>
                    ) : (
                      <span>
                        <span className="lesson-code">{l.code}</span> {l.title}
                        <span className="lesson-meta">{l.minutes} min</span>
                        <span className="lesson-lock" aria-label="Locked">🔒</span>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}

      {myTier === 0 && (
        <p style={{ marginTop: '1.5rem' }}>
          <Link className="btn btn-primary" href="/courses">
            View packages
          </Link>
        </p>
      )}
    </div>
  );
}
