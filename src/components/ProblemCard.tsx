import { useCallback, useEffect, useState } from 'react'
import { loadStatement } from '../lib/data.ts'
import { ratingOf } from '../lib/filters.ts'
import { reportUrl } from '../lib/report.ts'
import { useStore } from '../lib/store.tsx'
import { errorMessage, supabase, type SubmitResult } from '../lib/supabase.ts'
import { tagLabel } from '../lib/taxonomy.ts'
import { LETTERS, testLabel, type Letter, type ProblemMeta, type Segment, type Statement } from '../lib/types.ts'
import { Formula, SegmentsView } from './MathText.tsx'
import { Button, cx, Difficulty, ErrorNote, linkCls, Spinner } from './ui.tsx'

interface Props {
  meta: ProblemMeta
  challengeId?: string
  onNext?: () => void
  onSkip?: () => void
  nextLabel?: string
  /** Called after every graded submission. */
  onResult?: (r: SubmitResult) => void
}

interface Solution {
  h: string
  s: Segment[]
}

interface ArchiveAttempt {
  choice: Letter
  correct: boolean
  attempt_number: number
  total: number
  solution_revealed: boolean
  solution_locked: boolean
}

/** Wiki solutions, fetched from the server only after the player has answered (they reveal the answer). */
function Solutions({ meta, onReveal }: { meta: ProblemMeta; onReveal: () => void }) {
  const [sols, setSols] = useState<Solution[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    supabase.rpc('get_solutions', { p_problem_id: meta.id }).then(({ data, error: e }) => {
      if (!alive) return
      if (e) setError(errorMessage(e))
      else {
        setSols((data as Solution[]) ?? [])
        onReveal()
      }
    })
    return () => {
      alive = false
    }
  }, [meta.id, onReveal])
  return (
    <section className="mt-10 border-t border-line pt-6" aria-label="Solutions">
      <div className="mb-2 flex items-baseline justify-between gap-4">
        <h3 className="font-semibold">Solutions</h3>
        <a href={meta.url} target="_blank" rel="noreferrer" className="text-sm text-ink-3 hover:text-ink">
          From the AoPS Wiki
        </a>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      {!sols && !error && <Spinner label="Loading solutions" />}
      {sols && sols.length === 0 && <p className="text-sm text-ink-3">No written solutions here; see the AoPS Wiki.</p>}
      {sols?.map((sol, i) => (
        <div key={i} className={cx(i > 0 && 'mt-8')}>
          {sols.length > 1 && <h4 className="text-sm text-ink-3">{sol.h}</h4>}
          <SegmentsView segments={sol.s} />
        </div>
      ))}
    </section>
  )
}

const signed = (n: number) => `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(1)}`

export function ProblemCard({ meta, challengeId, onNext, onSkip, nextLabel = 'Next problem', onResult }: Props) {
  const { progress, live, badges, authReady, session, ensureUser, recordResult, toggleBookmark } = useStore()
  const [stmt, setStmt] = useState<Statement | null | undefined>(undefined)
  const [choice, setChoice] = useState<Letter | null>(null)
  const [busy, setBusy] = useState(false)
  const [submission, setSubmission] = useState<{ owner: string; result: SubmitResult } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reportOpen, setReportOpen] = useState(false)
  const [showSolutionsFor, setShowSolutionsFor] = useState<string | null>(null)
  const [attemptState, setAttemptState] = useState<{ owner: string; attempt: ArchiveAttempt | null } | null>(null)
  const [lookupError, setLookupError] = useState(false)
  const [reloadCount, setReloadCount] = useState(0)
  const userId = session?.user.id
  const showSolutions = !!userId && showSolutionsFor === userId
  const result = submission?.owner === userId ? submission?.result : null

  useEffect(() => {
    // Callers key this component by problem id, so state starts fresh for each problem.
    let alive = true
    loadStatement(meta.id, meta.y)
      .then((s) => alive && setStmt(s ?? null))
      .catch((e) => alive && setError(errorMessage(e)))
    return () => {
      alive = false
    }
  }, [meta.id, meta.y])

  const readAttempt = useCallback(async (signal?: AbortSignal) => {
    let request = supabase.rpc('get_archive_practice', { p_problem_id: meta.id })
    if (signal) request = request.abortSignal(signal)
    const { data, error } = await request
    if (error) throw error
    return data as ArchiveAttempt | null
  }, [meta.id])

  const rememberAttempt = useCallback((owner: string, attempt: ArchiveAttempt | null) => {
    setAttemptState((previous) => previous?.owner === owner &&
      ((previous.attempt?.total ?? 0) > (attempt?.total ?? 0) || previous.attempt?.solution_revealed)
      ? previous : { owner, attempt })
  }, [])

  const markRevealed = useCallback(() => {
    setAttemptState((previous) => previous?.owner === userId && previous?.attempt
      ? { owner: previous.owner, attempt: { ...previous.attempt, solution_revealed: true, solution_locked: true } }
      : previous)
  }, [userId])

  useEffect(() => {
    if (!userId) return
    const controller = new AbortController()
    void readAttempt(controller.signal).then((attempt) => {
      if (!controller.signal.aborted) rememberAttempt(userId, attempt)
    }).catch(() => {
      if (!controller.signal.aborted) setLookupError(true)
    })
    return () => controller.abort()
  }, [readAttempt, reloadCount, rememberAttempt, userId])

  const saved = attemptState?.owner === userId ? attemptState?.attempt : null
  const ready = authReady && (!userId || attemptState?.owner === userId)
  const closed = showSolutions || !!saved?.solution_locked || !!saved?.correct || (saved?.total ?? 0) >= 2
  const bookmarked = progress.bookmarks.has(meta.id)

  const submit = useCallback(async () => {
    if (!choice || busy || !ready || closed || choice === saved?.choice) return
    setBusy(true)
    setError(null)
    try {
      const owner = await ensureUser()
      const { data, error: err } = await supabase.rpc('submit_answer', {
        p_problem_id: meta.id,
        p_choice: choice,
        ...(challengeId ? { p_challenge_id: challengeId } : {}),
      })
      if (err) {
        if (err.code === 'PT409') rememberAttempt(owner, await readAttempt())
        throw err
      }
      const r = data as SubmitResult
      setSubmission({ owner, result: r })
      const total = (saved?.total ?? 0) + 1
      rememberAttempt(owner, {
        choice, correct: r.correct, attempt_number: total, total, solution_revealed: false, solution_locked: false,
      })
      if (!r.correct) setChoice(null)
      recordResult(meta.id, r)
      onResult?.(r)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }, [choice, busy, ready, closed, saved, ensureUser, meta.id, challengeId, readAttempt, recordResult, rememberAttempt, onResult])

  // Keyboard: A-E or 1-5 to choose, Enter to submit, N for next.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.closest('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return
      const k = e.key.toUpperCase()
      const idx = LETTERS.indexOf(k as Letter) >= 0 ? LETTERS.indexOf(k as Letter) : '12345'.indexOf(k)
      if (idx >= 0 && !closed && !busy && ready) {
        setChoice(LETTERS[idx])
      } else if (e.key === 'Enter' && choice && !closed && !t.closest('button, a')) {
        e.preventDefault()
        void submit()
      } else if (k === 'N' && saved && onNext && !busy) {
        onNext()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, choice, closed, ready, saved, submit, onNext])

  const rating = ratingOf(meta, live)
  const stats = live[meta.id]
  const badgeName = (id: string) => badges.find((b) => b.id === id)?.name ?? id
  const [first, ...also] = meta.tests
  const feedback = saved?.correct
    ? saved.attempt_number === 1 ? 'Correct on your first try.' : saved.attempt_number === 2 ? 'Correct on your second try.' : 'Correct.'
    : saved?.solution_revealed ? 'Solution revealed. This question is closed.'
      : showSolutions || saved?.solution_locked ? 'This question is closed.'
      : closed ? 'Both tries used.' : 'Incorrect. One try left.'

  return (
    <article>
      <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">
            {testLabel(first.t)} <span className="text-ink-3">·</span> Problem {first.n}
          </h2>
          <p className="mt-0.5 text-sm text-ink-3">
            {also.length > 0 && <>Also {also.map((r) => `${testLabel(r.t)} #${r.n}`).join(', ')} · </>}
            <Difficulty rating={rating} />
            {meta.tp.length > 0 && <> · {meta.tp.map(tagLabel).join(', ')}</>}
            {stats && stats[1] > 0 && <> · {Math.round((100 * stats[2]) / stats[1])}% of {stats[1]} solved it</>}
          </p>
        </div>
        <div className="flex items-center gap-4 text-sm">
          <button
            type="button"
            onClick={() => toggleBookmark(meta.id).catch((e) => setError(errorMessage(e)))}
            aria-pressed={bookmarked}
            className={cx('hover:text-ink', bookmarked ? 'text-accent' : 'text-ink-3')}
          >
            {bookmarked ? 'Bookmarked' : 'Bookmark'}
          </button>
          <div className="relative">
            <button type="button" onClick={() => setReportOpen((o) => !o)} aria-expanded={reportOpen} className="text-ink-3 hover:text-ink">
              Report
            </button>
            {reportOpen && (
              <div className="absolute right-0 z-10 mt-2 w-48 rounded-[3px] border border-line-2 bg-raised py-1">
                {(['tag', 'answer', 'display'] as const).map((k) => (
                  <a
                    key={k}
                    href={reportUrl(meta, k)}
                    target="_blank"
                    rel="noreferrer"
                    className="block px-3 py-1.5 text-ink-2 hover:bg-accent-soft hover:text-ink"
                    onClick={() => setReportOpen(false)}
                  >
                    {{ tag: 'Wrong topic', answer: 'Wrong answer', display: 'Displays incorrectly' }[k]}
                  </a>
                ))}
              </div>
            )}
          </div>
          <a href={meta.url} target="_blank" rel="noreferrer" className="text-ink-3 hover:text-ink" title="This problem on the AoPS Wiki (CC BY-SA)">
            Source
          </a>
        </div>
      </header>

      <div className="mt-6">
        {stmt === undefined && !error && <Spinner label="Loading problem" />}
        {stmt === null && <ErrorNote>This problem's text is missing from the data files.</ErrorNote>}
        {stmt && <SegmentsView segments={stmt.s} />}
      </div>

      {stmt && (
        <fieldset className="mt-6" disabled={busy || closed || !ready}>
          <legend className="sr-only">Answer choices</legend>
          {/* Equal heights, widths sized to each answer. */}
          <div className="flex flex-wrap items-stretch gap-2.5">
            {LETTERS.map((L, i) => {
              const selected = (choice ?? saved?.choice) === L
              const graded = saved?.choice === L
              return (
                <button
                  key={L}
                  type="button"
                  onClick={() => setChoice(L)}
                  aria-pressed={selected}
                  className={cx(
                    'flex min-h-14 min-w-20 items-center gap-3 rounded-md border px-4 py-2 text-left transition-colors',
                    graded && saved.correct && 'border-good bg-good-soft text-good',
                    graded && !saved.correct && 'border-bad bg-bad-soft text-bad',
                    !graded && selected && 'border-accent bg-accent text-accent-ink',
                    !graded && !selected && 'border-line-2 bg-raised hover:border-accent',
                  )}
                >
                  <span className="text-sm font-semibold opacity-70">{L}</span>
                  <span className="problem-text max-w-full overflow-x-auto text-base!">{stmt.ch ? <Formula v={`\\displaystyle ${stmt.ch[i]}`} /> : null}</span>
                </button>
              )
            })}
          </div>
        </fieldset>
      )}

      {error && <div className="mt-4"><ErrorNote>{error}</ErrorNote></div>}
      {!ready && lookupError && (
        <div className="mt-4 space-y-3">
          <ErrorNote>Could not load your saved answer.</ErrorNote>
          <Button variant="secondary" onClick={() => { setLookupError(false); setReloadCount((count) => count + 1) }}>Try again</Button>
        </div>
      )}

      {saved && (
        <div role="status" className="mt-5">
          <p className={cx('font-semibold', saved.correct ? 'text-good' : 'text-bad')}>
            {feedback}{' '}
            {result?.rated && (
              <span className="font-normal text-ink-2">
                Rating {signed(result.rating_delta)} to <span className="tabular-nums">{Math.round(result.rating)}</span>.
              </span>
            )}
          </p>
          {result && (result.daily_credit || result.new_badges.length > 0) && (
            <p className="mt-1 text-sm text-ink-2">
              {result.daily_credit && <>Daily problem done, daily streak {result.daily_streak}. </>}
              {result.new_badges.length > 0 && <>New badge: {result.new_badges.map(badgeName).join(', ')}.</>}
            </p>
          )}
        </div>
      )}

      <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3">
        {!closed && (
          <Button onClick={submit} disabled={!ready || !choice || busy || !stmt || choice === saved?.choice}>
            {busy ? 'Checking' : 'Submit'}
          </Button>
        )}
        {saved && onNext && <Button onClick={onNext} disabled={busy}>{nextLabel}</Button>}
        {onSkip && !saved && (
          <button type="button" onClick={onSkip} className="text-sm text-ink-2 hover:text-ink">
            Skip
          </button>
        )}
        {saved && !showSolutions && (
          <button type="button" disabled={busy} onClick={() => setShowSolutionsFor(userId ?? null)} className={cx('text-sm', linkCls)}>
            {saved.solution_revealed ? 'View solutions' : 'Reveal solutions'}
          </button>
        )}
      </div>

      {showSolutions && <Solutions meta={meta} onReveal={markRevealed} />}
    </article>
  )
}
