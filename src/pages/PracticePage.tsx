import { useEffect, useMemo, useRef, useState } from 'react'
import { FilterPanel } from '../components/FilterPanel.tsx'
import { ProblemCard } from '../components/ProblemCard.tsx'
import { Button, Spinner } from '../components/ui.tsx'
import { applyFilters, pickNext, type Filters } from '../lib/filters.ts'
import { navigate, type Route } from '../lib/router.ts'
import { useStore } from '../lib/store.tsx'
import { MAJOR_TOPICS } from '../lib/taxonomy.ts'
import type { ProblemMeta } from '../lib/types.ts'

// The problem on screen survives reloads and navigation, so refreshing can't reroll a hard one.
const CURRENT_KEY = 'amc.current'
const readKey = (k: string) => {
  try {
    return localStorage.getItem(k)
  } catch {
    return null
  }
}
const writeKey = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v)
  } catch {
    /* storage unavailable */
  }
}

export function PracticePage({ route }: { route: Route }) {
  const { canSaveProgress, session } = useStore()
  const userId = canSaveProgress ? session?.user.id : undefined
  return <ArchivePractice key={userId ?? 'unsaved'} route={route} currentKey={userId ? CURRENT_KEY + '.' + userId : undefined} />
}

function ArchivePractice({ route, currentKey }: { route: Route; currentKey?: string }) {
  const { problems, byId, filters, setFilters, progress, live, profile, dataError, authReady } = useStore()
  const [current, setCurrentState] = useState<ProblemMeta | null>(null)
  const [noNext, setNoNext] = useState(false)

  const setCurrent = (p: ProblemMeta | null) => {
    setCurrentState(p)
    setNoNext(false)
    if (currentKey) writeKey(currentKey, p?.id ?? '')
  }

  // "#/practice?topic=geometry" (from the profile's weakest-topic link) sets the filters once.
  const topic = MAJOR_TOPICS.find((value) => value === route.query.get('topic'))
  const topicFilters: Filters | null = topic ? { ...filters, topics: [topic], status: 'unsolved', mode: 'recommended' } : null
  useEffect(() => {
    if (topicFilters) {
      setFilters(topicFilters)
      window.history.replaceState(null, '', '#/practice')
    }
    // Run only when the query changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topic])

  const matching = useMemo(() => applyFilters(problems, filters, progress, live), [problems, filters, progress, live])
  const pParam = route.query.get('p')

  const next = () => {
    const problem = pickNext(matching, filters.mode, { currentId: current?.id, userRating: profile?.rating, live })
    if (!problem) {
      setNoNext(true)
      return
    }
    setCurrent(problem)
    if (pParam) navigate('practice')
    window.scrollTo(0, 0)
  }

  // Choose the problem: a deep link (#/practice?p=<id>) wins, then the saved problem, then a new
  // pick. Filter changes apply on the next pick, so they cannot skip the current problem.
  const filterKey = JSON.stringify(filters)
  const hasSelectedProblem = useRef(false)
  /* eslint-disable react-hooks/set-state-in-effect -- syncs from the route and saved storage */
  useEffect(() => {
    if (!authReady || !problems.length) return
    const firstRun = !hasSelectedProblem.current
    hasSelectedProblem.current = true
    const deep = pParam ? byId.get(pParam) : undefined
    if (deep) {
      if (deep.id !== current?.id) setCurrent(deep)
      return
    }
    if (firstRun) {
      const initialPool = topicFilters ? applyFilters(problems, topicFilters, progress, live) : matching
      const saved = !topicFilters && currentKey ? byId.get(readKey(currentKey) ?? '') : undefined
      setCurrent(saved ?? pickNext(initialPool, (topicFilters ?? filters).mode, { userRating: profile?.rating, live }))
      return
    }
    if (!current) {
      setCurrent(pickNext(matching, filters.mode, { userRating: profile?.rating, live }))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authReady, problems.length, filterKey, pParam, topic])
  /* eslint-enable react-hooks/set-state-in-effect */

  if (dataError) return <p className="text-bad">Couldn't load problems: {dataError}</p>
  if (!authReady || !problems.length) return <Spinner label="Loading practice" />
  const openSettings = route.query.get('settings') === '1'

  return (
    <div className="mx-auto max-w-2xl">
      {current ? (
        <ProblemCard
          key={current.id}
          meta={current}
          onNext={next}
        />
      ) : (
        <div className="py-10">
          <h2 className="text-lg font-semibold">No problems match these filters</h2>
          <p className="mt-2 text-sm text-ink-2">Change the practice settings below.</p>
        </div>
      )}
      {noNext && <p role="status" className="mt-4 text-sm text-ink-2">No other problems match these filters.</p>}
      <PracticeSettings key={String(openSettings)} filters={filters} initiallyOpen={openSettings} onApply={(nextFilters) => {
        setNoNext(false)
        setFilters(nextFilters)
      }} />
    </div>
  )
}

function PracticeSettings({ filters, initiallyOpen, onApply }: {
  filters: Filters
  initiallyOpen: boolean
  onApply: (next: Filters) => void
}) {
  const [draft, setDraft] = useState(filters)
  const panel = useRef<HTMLDetailsElement>(null)
  const summary = useRef<HTMLElement>(null)
  return (
    <details ref={panel} open={initiallyOpen} onToggle={(event) => {
      if (event.currentTarget.open) setDraft(filters)
    }} className="mt-3 border-t border-line pt-3 text-sm text-ink-2">
      <summary ref={summary} className="w-fit cursor-pointer py-2 hover:text-ink">Practice settings</summary>
      <div className="mt-4">
        <p className="mb-4">Changes apply to the next problem.</p>
        <FilterPanel filters={draft} onChange={setDraft} />
        <div className="mt-6">
          <Button onClick={() => {
            if (panel.current) panel.current.open = false
            summary.current?.focus()
            onApply(draft)
          }}>Apply settings</Button>
        </div>
      </div>
    </details>
  )
}
