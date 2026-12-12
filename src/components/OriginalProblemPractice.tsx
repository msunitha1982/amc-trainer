import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useStore } from '../lib/store.tsx'
import { errorMessage, supabase } from '../lib/supabase.ts'
import { LETTERS, type Segment } from '../lib/types.ts'
import { checkUnsavedAnswer, revealUnsavedSolution } from '../lib/unsavedPractice.ts'
import { Formula, SegmentsView } from './MathText.tsx'
import { PracticeSignIn } from './PracticeSignIn.tsx'
import { Button, cx, ErrorNote, Spinner } from './ui.tsx'

interface Choice {
  id: string
  latex: string
}

export interface SessionActions {
  loading: boolean
  finalQuestion: boolean
  move: (action: 'next' | 'finish') => void
}

interface ProblemProps {
  problemId: string
  version: number
  choices: Choice[]
  sessionActions?: SessionActions
}

interface SavedAttempt {
  attempt_number: number
  choice_id: string
  correct: boolean
  assisted: boolean
  solution_revealed: boolean
  hint_count: number
  hints_revealed: number
}

interface Solution {
  statement: Segment[]
  correct_choice_id: string
}

function ReadOnlyChoices({ choices }: { choices: Choice[] }) {
  return (
    <>
      <h2 className="sr-only">Answer choices</h2>
      <ol className="flex flex-wrap gap-2.5">
        {choices.map((choice, index) => (
          <li key={choice.id} className="flex min-w-20 max-w-full items-center gap-3 rounded-md border border-line-2 bg-raised p-3">
            <span className="text-sm font-semibold text-ink-2">{LETTERS[index]}</span>
            <span className="min-w-0 overflow-x-auto"><Formula v={choice.latex} /></span>
          </li>
        ))}
      </ol>
    </>
  )
}

export function OriginalProblemPractice(props: ProblemProps) {
  const { authReady, canSaveProgress, session } = useStore()

  if (!authReady) {
    return (
      <div className="mt-6">
        <ReadOnlyChoices choices={props.choices} />
        <Spinner label="Loading practice" />
      </div>
    )
  }

  const userId = canSaveProgress ? session?.user.id : undefined
  return <AttemptForm key={props.problemId + '/' + props.version + '/' + (userId ?? 'unsaved')} {...props} saveProgress={!!userId} />
}

function AttemptForm({ problemId, version, choices, sessionActions, saveProgress }: ProblemProps & { saveProgress: boolean }) {
  const [saved, setSaved] = useState<SavedAttempt | null | undefined>(saveProgress ? undefined : null)
  const [ticket] = useState(() => saveProgress ? undefined : crypto.randomUUID())
  const [loadFailed, setLoadFailed] = useState(false)
  const [loadCount, setLoadCount] = useState(0)
  const [choice, setChoice] = useState('')
  const [retryId, setRetryId] = useState<string | null>(null)
  const [busy, setBusy] = useState<'submit' | 'reveal' | 'hint' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [solution, setSolution] = useState<Solution | null>(null)
  const [hints, setHints] = useState<Segment[][]>([])
  const solutionHeading = useRef<HTMLElement>(null)
  const locked = !!saved && (saved.correct || saved.attempt_number >= 2 || saved.solution_revealed)
  const busyWithSession = !!busy || !!sessionActions?.loading

  useEffect(() => {
    if (!saveProgress) return
    const controller = new AbortController()
    async function load() {
      try {
        const { data, error } = await supabase.rpc('get_original_attempt', {
          p_problem_id: problemId, p_version: version,
        }).abortSignal(controller.signal)
        if (error) throw error
        if (controller.signal.aborted) return
        const attempt = data as SavedAttempt | null
        setSaved(attempt)
        setChoice(attempt?.choice_id ?? '')
      } catch {
        if (!controller.signal.aborted) setLoadFailed(true)
      }
    }
    void load()
    return () => controller.abort()
  }, [loadCount, problemId, version, saveProgress])

  useEffect(() => {
    if (solution) solutionHeading.current?.focus()
  }, [solution])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!choice || busyWithSession || saved === undefined || locked || choice === saved?.choice_id) return
    setBusy('submit')
    setError(null)
    try {
      if (ticket) {
        const attempt = await checkUnsavedAnswer(ticket, problemId, version, choice, saved?.attempt_number ?? 0)
        setSaved({ ...attempt, choice_id: choice, assisted: false, solution_revealed: false, hint_count: 0, hints_revealed: 0 })
        return
      }
      const requestId = retryId ?? crypto.randomUUID()
      setRetryId(requestId)
      const { data, error } = await supabase.rpc('submit_original_answer', {
        p_problem_id: problemId,
        p_version: version,
        p_choice_id: choice,
        p_request_id: requestId,
        p_previous_attempt: saved?.attempt_number ?? 0,
      })
      if (error) {
        // Keep the request ID if the outcome is uncertain.
        if (['22023', 'P0002', '28000', '42501', 'PT429'].includes(error.code)) setRetryId(null)
        throw error
      }
      if (!data) throw new Error('Could not confirm that your answer was saved. Try again.')
      const attempt = data as SavedAttempt
      setSaved(attempt)
      setChoice(attempt.choice_id)
      setRetryId(null)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  async function reveal() {
    if (!saved || busyWithSession || retryId) return
    setBusy('reveal')
    setError(null)
    try {
      const { data, error } = await (ticket
        ? revealUnsavedSolution(ticket, problemId, version)
        : supabase.rpc('reveal_original_solution', { p_problem_id: problemId, p_version: version }))
      if (error) throw error
      if (!data) throw new Error('Could not load the worked solution. Try again.')
      setSolution(data as Solution)
      setSaved({ ...saved, solution_revealed: true })
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  async function showHint(through: number) {
    if (!saved || locked || busyWithSession || retryId) return
    setBusy('hint')
    setError(null)
    try {
      const { data, error } = await supabase.rpc('get_original_hints', {
        p_problem_id: problemId, p_version: version, p_through: through,
      })
      if (error) throw error
      const opened = data as Segment[][]
      setHints(opened)
      setSaved({ ...saved, hints_revealed: opened.length })
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  if (saved === undefined) {
    return (
      <div className="mt-6 space-y-3">
        <ReadOnlyChoices choices={choices} />
        {loadFailed ? (
          <>
            <ErrorNote>Could not load your saved answer.</ErrorNote>
            <Button variant="secondary" onClick={() => { setLoadFailed(false); setLoadCount((count) => count + 1) }}>Retry</Button>
          </>
        ) : <Spinner label="Loading saved answer" />}
      </div>
    )
  }

  const correctLetter = LETTERS[choices.findIndex(({ id }) => id === solution?.correct_choice_id)]
  const savedHintsHidden = !!saved && saved.hints_revealed > hints.length
  const feedback = saved?.correct
    ? saved.attempt_number === 1 ? 'Correct on your first try.' : saved.attempt_number === 2 ? 'Correct on your second try.' : 'Correct.'
    : saved?.solution_revealed ? 'Solution revealed. This question is closed.'
      : locked ? 'Both tries used.' : 'Incorrect. One try left.'
  const next = sessionActions && locked && (
    <Button className="min-h-11" disabled={busyWithSession} onClick={() => sessionActions.move('next')}>
      {sessionActions.finalQuestion ? 'See summary' : 'Next question'}
    </Button>
  )

  return (
    <div className="mt-6">
      <form onSubmit={(event) => void submit(event)}>
        <fieldset disabled={busyWithSession || !!retryId || locked}>
          <legend className="sr-only">Answer choices</legend>
          <div className="flex flex-wrap gap-2.5">
            {choices.map((answer, index) => (
              <label key={answer.id} className={cx(
                'flex min-h-14 min-w-20 max-w-full items-center gap-3 rounded-md border p-3 focus-within:ring-2 focus-within:ring-accent',
                choice === answer.id ? 'border-accent bg-accent-soft' : 'border-line-2 bg-raised',
              )}>
                <input
                  type="radio" name="original-choice" value={answer.id}
                  checked={choice === answer.id} onChange={() => setChoice(answer.id)} className="accent-accent"
                />
                <span className="text-sm font-semibold text-ink-2">{LETTERS[index]}</span>
                <span className="min-w-0 overflow-x-auto"><Formula v={answer.latex} /></span>
              </label>
            ))}
          </div>
        </fieldset>
        {saved && (
          <p role="status" className={cx('mt-4 text-sm font-semibold', saved.correct ? 'text-good' : 'text-ink')}>
            {feedback}
          </p>
        )}
        <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2">
          {!locked && (
            <Button className="min-h-11" type="submit" disabled={busyWithSession || !choice || choice === saved?.choice_id}>
              {busy === 'submit' ? 'Checking answer…' : retryId ? 'Try sending again' : 'Check answer'}
            </Button>
          )}
          {!solution && next}
          {saved && !locked && (savedHintsHidden || saved.hints_revealed < saved.hint_count) && (
            <Button variant="quiet" disabled={busyWithSession || !!retryId}
              onClick={() => void showHint(saved.hints_revealed + (savedHintsHidden ? 0 : 1))}>
              {busy === 'hint' ? 'Loading hint…' : savedHintsHidden ? 'View hints' : hints.length ? 'Next hint' : 'Show hint'}
            </Button>
          )}
          {saved && !solution && (
            <Button variant="quiet" disabled={busyWithSession || !!retryId} onClick={() => void reveal()}>
              {busy === 'reveal' ? 'Loading solution…' : locked ? 'View solution' : 'Reveal solution'}
            </Button>
          )}
        </div>
      </form>
      {error && <div className="mt-4"><ErrorNote>{error}</ErrorNote></div>}
      {!!hints.length && !solution && (
        <section aria-label="Hints" className="mt-6 border-t border-line pt-4">
          <h2 className="font-semibold">Hints</h2>
          <ol className="list-decimal space-y-2 pl-5">
            {hints.map((hint, index) => <li key={index}><SegmentsView segments={hint} /></li>)}
          </ol>
        </section>
      )}
      {solution && (
        <details open aria-labelledby="original-solution-heading" className="mt-6 border-t border-line pt-3">
          <summary id="original-solution-heading" ref={solutionHeading} className="w-fit cursor-pointer py-2 font-semibold">
            Worked solution
          </summary>
          <p className="mt-1 text-sm text-ink-2">Correct answer: {correctLetter}</p>
          <SegmentsView segments={solution.statement} />
        </details>
      )}
      {solution && next && <div className="mt-5">{next}</div>}
      {ticket && saved && <p className="mt-4"><PracticeSignIn quiet /></p>}
      {sessionActions && locked && !sessionActions.finalQuestion && (
        <details className="mt-7 border-t border-line pt-3 text-sm text-ink-2">
          <summary className="w-fit cursor-pointer py-2 hover:text-ink">Session options</summary>
          <Button variant="quiet" disabled={busyWithSession || !!retryId} onClick={() => sessionActions.move('finish')}>
            End session
          </Button>
        </details>
      )}
    </div>
  )
}
