import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireMember } from '@/lib/auth';
import { renderMarkdown } from '@/lib/markdown';
import { recordLessonOpen } from '../actions';
import Quiz from '@/components/Quiz';

type LessonRow = {
  id: number;
  code: string;
  position: number;
  title: string;
  minutes: number;
  is_free: boolean;
  body_markdown: string;
  takeaway: string;
  quiz: { q: string; options: string[]; answer: number }[];
  module_id: number;
};

type CatalogRow = {
  id: number;
  code: string;
  position: number;
  module_id: number;
  module_number: number;
  tier: number;
  is_free: boolean;
};

export default async function LessonPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const { supabase, user, profile } = await requireMember(`/dashboard/lessons/${code}`);

  const [{ data: catalog }, { data: ent }] = await Promise.all([
    supabase
      .from('lesson_catalog')
      .select('*')
      .order('module_number', { ascending: true })
      .order('position', { ascending: true })
      .returns<CatalogRow[]>(),
    supabase.from('entitlements').select('tier').eq('member_id', user.id).maybeSingle<{ tier: number }>(),
  ]);

  const myTier = ent?.tier ?? 0;
  const list = catalog ?? [];
  const idx = list.findIndex((l) => l.code === code);
  if (idx === -1) notFound();

  const meta = list[idx];
  const unlocked = meta.is_free || profile.role === 'admin' || myTier >= meta.tier;
  if (!unlocked) {
    return (
      <div className="dash-card">
        <h1>Locked</h1>
        <p>You need a higher package to view this lesson.</p>
        <Link className="btn btn-primary" href="/courses">
          View packages
        </Link>
      </div>
    );
  }

  const { data: lesson } = await supabase
    .from('lessons')
    .select('id, code, position, title, minutes, is_free, body_markdown, takeaway, quiz, module_id')
    .eq('code', code)
    .single<LessonRow>();
  if (!lesson) notFound();

  const { data: prog } = await supabase
    .from('lesson_progress')
    .select('quiz_score, completed_at')
    .eq('member_id', user.id)
    .eq('lesson_id', lesson.id)
    .maybeSingle<{ quiz_score: number | null; completed_at: string | null }>();

  await recordLessonOpen(lesson.id);

  const prev = idx > 0 ? list[idx - 1] : null;
  const next = idx < list.length - 1 ? list[idx + 1] : null;
  const nextUnlocked = next ? next.is_free || profile.role === 'admin' || myTier >= next.tier : false;

  const html = renderMarkdown(lesson.body_markdown);

  return (
    <div className="dash-card lesson-page">
      <p className="lesson-crumb">
        <Link href="/dashboard/lessons">← All lessons</Link>
      </p>
      <h1>
        {lesson.code} {lesson.title}
      </h1>
      <p className="muted">{lesson.minutes} min read</p>

      <div className="lesson-body" dangerouslySetInnerHTML={{ __html: html }} />

      {lesson.takeaway && (
        <div className="lesson-takeaway">
          <strong>Key takeaway:</strong> {lesson.takeaway}
        </div>
      )}

      <Quiz
        lessonId={lesson.id}
        lessonCode={lesson.code}
        questions={lesson.quiz}
        alreadyScore={prog?.quiz_score ?? null}
        nextHref={next && nextUnlocked ? `/dashboard/lessons/${next.code}` : next ? '/courses' : null}
      />

      <div className="lesson-nav">
        {prev ? (
          <Link className="btn btn-outline" href={`/dashboard/lessons/${prev.code}`}>
            ← Previous
          </Link>
        ) : (
          <span />
        )}
        {next && (
          <Link className="btn btn-outline" href={nextUnlocked ? `/dashboard/lessons/${next.code}` : '/courses'}>
            Next →
          </Link>
        )}
      </div>
    </div>
  );
}
