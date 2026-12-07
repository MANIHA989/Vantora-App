'use client';

import { useState, useTransition } from 'react';
import { markLessonComplete } from '@/app/dashboard/lessons/actions';

type Question = { q: string; options: string[]; answer: number };

export default function Quiz({
  lessonId,
  lessonCode,
  questions,
  alreadyScore,
  nextHref,
}: {
  lessonId: number;
  lessonCode: string;
  questions: Question[];
  alreadyScore: number | null;
  nextHref: string | null;
}) {
  const [picks, setPicks] = useState<(number | null)[]>(questions.map(() => null));
  const [checked, setChecked] = useState(alreadyScore !== null);
  const [saving, startSaving] = useTransition();
  const [saved, setSaved] = useState(alreadyScore !== null);
  const [error, setError] = useState<string | null>(null);

  const allAnswered = picks.every((p) => p !== null);
  const score = questions.reduce((n, q, i) => (picks[i] === q.answer ? n + 1 : n), 0);

  function check() {
    if (!allAnswered) return;
    setChecked(true);
  }

  function save() {
    setError(null);
    startSaving(async () => {
      const res = await markLessonComplete(lessonId, lessonCode, score);
      if (!res.ok) setError(res.error ?? 'Something went wrong.');
      else setSaved(true);
    });
  }

  return (
    <div className="quiz">
      <h3>Quick check</h3>
      {questions.map((q, qi) => (
        <fieldset key={qi} className="quiz-q" disabled={checked}>
          <legend>{q.q}</legend>
          {q.options.map((opt, oi) => {
            const isPicked = picks[qi] === oi;
            const isCorrect = checked && oi === q.answer;
            const isWrongPick = checked && isPicked && oi !== q.answer;
            return (
              <label
                key={oi}
                className={
                  'quiz-opt' + (isCorrect ? ' quiz-opt-correct' : '') + (isWrongPick ? ' quiz-opt-wrong' : '')
                }
              >
                <input
                  type="radio"
                  name={`q${qi}`}
                  checked={isPicked}
                  onChange={() => {
                    const next = [...picks];
                    next[qi] = oi;
                    setPicks(next);
                  }}
                />
                {opt}
              </label>
            );
          })}
        </fieldset>
      ))}

      {!checked ? (
        <button type="button" className="btn btn-primary" onClick={check} disabled={!allAnswered}>
          Check answers
        </button>
      ) : (
        <div className="quiz-result">
          <p>
            You scored <strong>{score}</strong> out of {questions.length}.
          </p>
          {!saved ? (
            <button type="button" className="btn btn-primary" onClick={save} disabled={saving}>
              {saving ? 'Saving…' : 'Mark complete'}
            </button>
          ) : (
            <p className="quiz-done">Saved. Lesson marked complete ✓</p>
          )}
          {error && <p className="form-error">{error}</p>}
          {saved && nextHref && (
            <p style={{ marginTop: '0.75rem' }}>
              <a className="btn btn-outline" href={nextHref}>
                Next lesson →
              </a>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
