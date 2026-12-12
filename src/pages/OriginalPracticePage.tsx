import { useEffect, useRef, useState } from 'react'
import type { SessionActions } from '../components/OriginalProblemPractice.tsx'
import { OriginalProblemDetail } from '../components/OriginalProblemDetail.tsx'
import { OriginalPracticeFilters } from '../components/OriginalPracticeFilters.tsx'
import { PracticeSignIn } from '../components/PracticeSignIn.tsx'
import { Button, ErrorNote, linkCls, Spinner } from '../components/ui.tsx'
import { loadOriginalProblem, readOriginalFilters, type OriginalProblem } from '../lib/originalProblems.ts'
import { href } from '../lib/router.ts'
import { useStore } from '../lib/store.tsx'
import { errorMessage, supabase } from '../lib/supabase.ts'

type Outcome = 'first' | 'second' | 'second_with_hint' | 'missed' | 'skipped'
type Item = { problem_id: string; version: number }

interface PracticeSession {
  id: string
  items: Item[]
  outcomes: Outcome[]
  finished: boolean
}

export function OriginalPracticePage({ query }: { query: URLSearchParams }) {
  const { authReady, canSaveProgress, session } = useStore()
  return (
    <div className="mx-auto max-w-2xl">
      {!authReady ? <Spinner label="Loading practice" /> : canSaveProgress && session
        ? <AccountPractice key={session.user.id} query={query} />
        : (
          <>
            <h1 className="mb-4 text-xl font-semibold">Practice set</h1>
            <PracticeSignIn />
            <p className="mt-4 text-sm text-ink-2">
              For practice without an account, <a href={href('problems')} className={linkCls}>pick a question from the Problem Bank</a>.
            </p>
          </>
        )}
    </div>
  )
}

function AccountPractice({ query }: { query: URLSearchParams }) {
  const [practice, setPractice] = useState<PracticeSession | null | undefined>(undefined)
  const [filters, setFilters] = useState(() => readOriginalFilters(query))
  const [loadCount, setLoadCount] = useState(0)
  const [busy, setBusy] = useState(false)
  const [empty, setEmpty] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestId = useRef<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const { data, error } = await supabase.rpc('get_original_session').abortSignal(controller.signal)
        if (error) throw error
        if (!controller.signal.aborted) setPractice(data as PracticeSession | null)
      } catch (err) {
        if (!controller.signal.aborted) setError(errorMessage(err))
      }
    }
    void load()
    return () => controller.abort()
  }, [loadCount])

  async function start() {
    setBusy(true)
    setError(null)
    setEmpty(false)
    requestId.current ??= crypto.randomUUID()
    try {
      const { data, error } = await supabase.rpc('start_original_session', {
        p_id: requestId.current,
        p_contest: filters.contest || null,
        p_topic: filters.topic || null,
      })
      if (error) throw error
      requestId.current = null
      if (data) setPractice(data as PracticeSession)
      else setEmpty(true)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function move(action: 'next' | 'finish') {
    if (!practice || practice.finished || busy) return
    setBusy(true)
    setError(null)
    try {
      const { data, error } = await supabase.rpc('advance_original_session', {
        p_id: practice.id, p_position: practice.outcomes.length, p_action: action,
      })
      if (error) throw error
      setPractice(data as PracticeSession)
      window.scrollTo(0, 0)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  if (practice === undefined) {
    return error ? (
      <div className="space-y-3">
        <ErrorNote>{error}</ErrorNote>
        <Button variant="secondary" onClick={() => { setError(null); setLoadCount((n) => n + 1) }}>Try again</Button>
      </div>
    ) : <Spinner label="Loading practice session" />
  }

  if (practice && !practice.finished) {
    const position = practice.outcomes.length
    const item = practice.items[position]
    return (
      <>
        <p className="mb-3 text-sm text-ink-2">Question {position + 1} of {practice.items.length}</p>
        <SessionQuestion key={practice.id + '/' + position} item={item} actions={{
          loading: busy, finalQuestion: position + 1 === practice.items.length,
          move: (action) => void move(action),
        }} />
        {error && <div className="mt-4"><ErrorNote>{error}</ErrorNote></div>}
      </>
    )
  }

  return (
    <>
      {practice ? <SessionSummary practice={practice} /> : (
        <h1 className="text-xl font-semibold">Practice set</h1>
      )}
      <div className="mt-6 space-y-4">
        <OriginalPracticeFilters filters={filters} onChange={(next) => { setFilters(next); setEmpty(false) }} />
        <Button disabled={busy} onClick={() => void start()}>
          {busy ? 'Starting practice…' : practice ? 'Start another session' : 'Start session'}
        </Button>
        {empty && (
          <p role="status" className="text-sm text-ink-2">
            No new questions match these filters. <a className={linkCls} href={href('practice')}>Back to practice</a>
          </p>
        )}
        {error && <ErrorNote>{error}</ErrorNote>}
      </div>
    </>
  )
}

function SessionQuestion({ item, actions }: { item: Item; actions: SessionActions }) {
  const [problem, setProblem] = useState<OriginalProblem | null | undefined>(undefined)
  const [failed, setFailed] = useState(false)
  const [loadCount, setLoadCount] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void loadOriginalProblem(item.problem_id, controller.signal, item.version).then((data) => {
      if (!controller.signal.aborted) setProblem(data)
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true)
    })
    return () => controller.abort()
  }, [item.problem_id, item.version, loadCount])

  if (problem) return <OriginalProblemDetail problem={problem} sessionActions={actions} />
  if (problem === undefined && !failed) return <Spinner label="Loading question" />
  return (
    <div className="space-y-4">
      <ErrorNote>{failed ? 'Could not load this question.' : 'This question is no longer available.'}</ErrorNote>
      <div className="flex flex-wrap gap-3">
        {failed && <Button variant="secondary" onClick={() => { setFailed(false); setLoadCount((n) => n + 1) }}>Try again</Button>}
        {!failed && <Button variant="quiet" disabled={actions.loading} onClick={() => actions.move('finish')}>End session</Button>}
      </div>
    </div>
  )
}

function SessionSummary({ practice }: { practice: PracticeSession }) {
  const count = (outcome: Outcome) => practice.outcomes.filter((item) => item === outcome).length
  const rows = [
    ['Correct on the first try', count('first')],
    ['Correct on the second try', count('second') + count('second_with_hint')],
    ['Missed', count('missed')],
    ...(count('skipped') ? [['Skipped', count('skipped')] as const] : []),
    ['Unfinished', practice.items.length - practice.outcomes.length],
  ] as const
  const assisted = count('second_with_hint')
  return (
    <section aria-labelledby="practice-summary-heading">
      <h1 id="practice-summary-heading" className="text-2xl font-semibold tracking-tight">Session summary</h1>
      <dl className="mt-5 grid max-w-md gap-2 text-sm">
        {rows.map(([label, total]) => (
          <div key={label} className="flex justify-between gap-4 border-b border-line py-2">
            <dt>{label}{label === 'Correct on the second try' && !!assisted && (
              <span className="text-ink-2"> ({assisted} with a hint)</span>
            )}</dt>
            <dd className="tabular-nums">{total}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
