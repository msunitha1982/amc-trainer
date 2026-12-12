import { useCallback, useEffect, useRef, useState } from 'react'
import { loadStatement } from '../lib/data.ts'
import { ratingOf } from '../lib/filters.ts'
import { reportUrl } from '../lib/report.ts'
import { useStore } from '../lib/store.tsx'
import { errorMessage, supabase, type SubmitResult } from '../lib/supabase.ts'
import { tagLabel } from '../lib/taxonomy.ts'
import { LETTERS, refLabel, testLabel, type Letter, type ProblemMeta, type Segment, type Statement } from '../lib/types.ts'
import { checkUnsavedAnswer, revealUnsavedSolution } from '../lib/unsavedPractice.ts'
import { Formula, SegmentsView } from './MathText.tsx'
import { PracticeSignIn } from './PracticeSignIn.tsx'
import { Button, cx, Difficulty, ErrorNote, linkCls, Spinner } from './ui.tsx'

interface Props {
  meta: ProblemMeta
  challengeId?: string
  onNext?: () => void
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
function Solutions({ meta, ticket, onReveal }: { meta: ProblemMeta; ticket?: string; onReveal: () => void }) {
  const [sols, setSols] = useState<Solution[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    const request = ticket
      ? revealUnsavedSolution(ticket, meta.id, null)
      : supabase.rpc('get_solutions', { p_problem_id: meta.id })
    request.then(({ data, error: e }) => {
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
  }, [meta.id, ticket, onReveal])
  return (
    <details open className="mt-6 border-t border-line pt-3" aria-label="Solutions">
      <summary className="w-fit cursor-pointer py-2 font-semibold">Solutions</summary>
      <div className="mb-2 flex items-baseline justify-between gap-4">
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
    </details>
  )
}

export function ProblemCard(props: Props) {
  const { canSaveProgress, session } = useStore()
  const userId = canSaveProgress ? session?.user.id : undefined
  return <ArchivePractice key={userId ?? 'unsaved'} {...props} userId={userId} />
}

function ArchivePractice({ meta, challengeId, onNext, nextLabel = 'Next problem', onResult, userId }: Props & { userId?: string }) {
  const { progress, live, authReady, ensureUser, recordResult, toggleBookmark } = useStore()
  const [stmt, setStmt] = useState<Statement | null | undefined>(undefined)
  const [choice, setChoice] = useState<Letter | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showSolutions, setShowSolutions] = useState(false)
  const [saved, setSaved] = useState<ArchiveAttempt | null | undefined>(userId ? undefined : null)
  const [lookupError, setLookupError] = useState(false)
  const [reloadCount, setReloadCount] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  const [ticket] = useState(() => userId ? undefined : crypto.randomUUID())

  useEffect(() => {
    // Callers key this component by problem id, so state starts fresh for each problem.
    heading.current?.focus({ preventScroll: true })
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

  const rememberAttempt = useCallback((attempt: ArchiveAttempt | null) => {
    setSaved((previous) => (previous?.total ?? 0) > (attempt?.total ?? 0) || previous?.solution_revealed
      ? previous : attempt)
  }, [])

  const markRevealed = useCallback(() => {
    setSaved((previous) => previous
      ? { ...previous, solution_revealed: true, solution_locked: true }
      : previous)
  }, [])

  useEffect(() => {
    if (!userId) return
    const controller = new AbortController()
    void readAttempt(controller.signal).then((attempt) => {
      if (!controller.signal.aborted) rememberAttempt(attempt)
    }).catch(() => {
      if (!controller.signal.aborted) setLookupError(true)
    })
    return () => controller.abort()
  }, [readAttempt, reloadCount, rememberAttempt, userId])

  const ready = authReady && saved !== undefined
  const closed = showSolutions || !!saved?.solution_locked || !!saved?.correct || (saved?.total ?? 0) >= 2
  const bookmarked = progress.bookmarks.has(meta.id)

  const submit = useCallback(async () => {
    if (!stmt || !choice || busy || !ready || closed || choice === saved?.choice) return
    setBusy(true)
    setError(null)
    try {
      const previous = saved?.total ?? 0
      if (ticket) {
        const result = await checkUnsavedAnswer(ticket, meta.id, null, choice, previous)
        rememberAttempt({ ...result, choice, total: result.attempt_number, solution_revealed: false, solution_locked: false })
        if (!result.correct) setChoice(null)
        return
      }
      await ensureUser()
      const { data, error: err } = await supabase.rpc('submit_answer', {
        p_problem_id: meta.id,
        p_choice: choice,
        ...(challengeId ? { p_challenge_id: challengeId } : {}),
      })
      if (err) {
        if (err.code === 'PT409') rememberAttempt(await readAttempt())
        throw err
      }
      const r = data as SubmitResult
      const total = previous + 1
      rememberAttempt({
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
  }, [stmt, choice, busy, ready, closed, saved, ticket, ensureUser, meta.id, challengeId, readAttempt, recordResult, rememberAttempt, onResult])

  // Keyboard: A-E or 1-5 to choose, Enter to submit, N for next.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.closest('header, details, input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return
      const k = e.key.toUpperCase()
      const idx = LETTERS.indexOf(k as Letter) >= 0 ? LETTERS.indexOf(k as Letter) : '12345'.indexOf(k)
      if (idx >= 0 && !closed && !busy && ready) {
        setChoice(LETTERS[idx])
      } else if (e.key === 'Enter' && choice && ready && !closed && !t.closest('button, a')) {
        e.preventDefault()
        void submit()
      } else if (k === 'N' && saved && closed && onNext && !busy) {
        onNext()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, choice, closed, ready, saved, submit, onNext])

  const rating = ratingOf(meta, live)
  const [first, ...also] = meta.tests
  const feedback = saved?.correct
    ? saved.attempt_number === 1 ? 'Correct on your first try.' : saved.attempt_number === 2 ? 'Correct on your second try.' : 'Correct.'
    : saved?.solution_revealed ? 'Solution revealed. This question is closed.'
      : showSolutions || saved?.solution_locked ? 'This question is closed.'
      : closed ? 'Both tries used.' : 'Incorrect. One try left.'

  return (
    <article>
      <h2 ref={heading} tabIndex={-1} className="text-sm font-medium text-ink-2 focus:outline-none">
        {testLabel(first.t)} · Problem {first.n}
      </h2>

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
        <p role="status" className={cx('mt-4 text-sm font-semibold', saved.correct ? 'text-good' : 'text-ink')}>
          {feedback}
        </p>
      )}

      <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2">
        {!closed && (
          <Button className="min-h-11" onClick={submit} disabled={!ready || !choice || busy || !stmt || choice === saved?.choice}>
            {busy ? 'Checking…' : 'Check answer'}
          </Button>
        )}
        {closed && onNext && !showSolutions && <Button className="min-h-11" onClick={onNext} disabled={busy}>{nextLabel}</Button>}
        {saved && !showSolutions && (
          <Button variant="quiet" disabled={busy} onClick={() => setShowSolutions(true)}>
            {saved.solution_locked || saved.correct || closed ? 'View solution' : 'Reveal solution'}
          </Button>
        )}
      </div>

      {showSolutions && <Solutions meta={meta} ticket={ticket} onReveal={markRevealed} />}
      {showSolutions && onNext && (
        <div className="mt-5"><Button className="min-h-11" onClick={onNext}>{nextLabel}</Button></div>
      )}
      {!userId && saved && <p className="mt-4"><PracticeSignIn archiveProblemId={meta.id} quiet /></p>}

      <details className="mt-7 border-t border-line pt-3 text-sm text-ink-2">
        <summary className="w-fit cursor-pointer py-2 hover:text-ink">Problem details</summary>
        <p className="mt-2">
          <Difficulty rating={rating} />
          {meta.tp.length > 0 && <> · {meta.tp.map(tagLabel).join(', ')}</>}
          {also.length > 0 && <> · Also {also.map((r) => refLabel(r)).join(', ')}</>}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <a href={meta.url} target="_blank" rel="noreferrer" className={linkCls}>Source and attribution</a>
          {userId && (
            <button type="button" aria-pressed={bookmarked} className={linkCls}
              onClick={() => toggleBookmark(meta.id).catch((e) => setError(errorMessage(e)))}>
              {bookmarked ? 'Bookmarked' : 'Bookmark'}
            </button>
          )}
          <details>
            <summary className="cursor-pointer hover:text-ink">Report a problem</summary>
            <ul className="mt-2 space-y-2">
              {(['tag', 'answer', 'display'] as const).map((kind) => (
                <li key={kind}>
                  <a href={reportUrl(meta, kind)} target="_blank" rel="noreferrer" className={linkCls}>
                    {{ tag: 'Wrong topic', answer: 'Wrong answer', display: 'Display issue' }[kind]}
                  </a>
                </li>
              ))}
            </ul>
          </details>
        </div>
      </details>
    </article>
  )
}
