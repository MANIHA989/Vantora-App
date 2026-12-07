'use server';

import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';

export async function markLessonComplete(lessonId: number, lessonCode: string, quizScore: number | null) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'You need to be signed in.' };

  const { error } = await supabase
    .from('lesson_progress')
    .upsert(
      {
        member_id: user.id,
        lesson_id: lessonId,
        completed_at: new Date().toISOString(),
        quiz_score: quizScore,
      },
      { onConflict: 'member_id,lesson_id' },
    );

  if (error) return { ok: false, error: 'Could not save your progress. Please try again.' };

  revalidatePath('/dashboard/lessons');
  revalidatePath(`/dashboard/lessons/${lessonCode}`);
  return { ok: true };
}

export async function recordLessonOpen(lessonId: number) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return;

  // Only create the row if it doesn't exist yet - don't clobber completed_at/quiz_score.
  await supabase
    .from('lesson_progress')
    .upsert(
      { member_id: user.id, lesson_id: lessonId },
      { onConflict: 'member_id,lesson_id', ignoreDuplicates: true },
    );
}
