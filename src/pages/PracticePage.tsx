import { useEffect, useMemo, useRef, useState } from 'react'
import { FilterPanel } from '../components/FilterPanel.tsx'
import { ProblemCard } from '../components/ProblemCard.tsx'
import { Button, Spinner } from '../components/ui.tsx'
import { applyFilters, pickNext, type Filters } from '../lib/filters.ts'
import { navigate, type Route } from '../lib/router.ts'
import { useStore } from '../lib/store.tsx'
import { MAJOR_TOPICS, type MajorTopic } from '../lib/taxonomy.ts'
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
  const { problems, byId, filters, setFilters, progress, live, profile, dataError, authReady, canSaveProgress } = useStore()
  const [current, setCurrentState] = useState<ProblemMeta | null>(null)
  const [skipped, setSkipped] = useState<Set<string>>(() => new Set())

  const setCurrent = (p: ProblemMeta | null) => {
    setCurrentState(p)
    if (canSaveProgress) writeKey(CURRENT_KEY, p?.id ?? '')
  }

  // "#/practice?topic=geometry" (from the profile's weakest-topic link) sets the filters once.
  const topicParam = route.query.get('topic')
  useEffect(() => {
    if (topicParam && MAJOR_TOPICS.includes(topicParam as MajorTopic)) {
      setFilters({ ...filters, topics: [topicParam], status: 'unsolved', mode: 'recommended' })
      window.history.replaceState(null, '', '#/practice')
    }
    // Run only when the query changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topicParam])

  const matching = useMemo(() => applyFilters(problems, filters, progress, live), [problems, filters, progress, live])
  const matchingIds = useMemo(() => new Set(matching.map((p) => p.id)), [matching])
  const pParam = route.query.get('p')

  const next = (avoid = skipped) => {
    setCurrent(pickNext(matching, filters.mode, { currentId: current?.id, avoid, userRating: profile?.rating, live }))
    if (pParam) navigate('practice')
    window.scrollTo(0, 0)
  }

  // Choose the problem: a deep link (#/practice?p=<id>) wins, then the saved problem, then a new
  // pick. Afterwards, only a filter change that excludes the current problem replaces it; progress
  // updates after an answer must not swap the problem out from under its result.
  const filterKey = JSON.stringify(filters)
  const lastFilterKey = useRef<string | null>(null)
  /* eslint-disable react-hooks/set-state-in-effect -- syncs from the route and saved storage */
  useEffect(() => {
    if (!authReady || !problems.length) return
    const firstRun = lastFilterKey.current === null
    const filtersChanged = !firstRun && lastFilterKey.current !== filterKey
    lastFilterKey.current = filterKey
    const deep = pParam ? byId.get(pParam) : undefined
    if (deep) {
      if (deep.id !== current?.id) setCurrent(deep)
      return
    }
    if (firstRun) {
      const saved = canSaveProgress ? byId.get(readKey(CURRENT_KEY) ?? '') : undefined
      setCurrent(saved ?? pickNext(matching, filters.mode, { avoid: skipped, userRating: profile?.rating, live }))
      return
    }
    if (!current || (filtersChanged && !matchingIds.has(current.id))) {
      setCurrent(pickNext(matching, filters.mode, { avoid: skipped, userRating: profile?.rating, live }))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authReady, problems.length, filterKey, pParam])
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
          onNext={() => next()}
          onSkip={() => {
            const s = new Set(skipped).add(current.id)
            setSkipped(s)
            next(s)
          }}
        />
      ) : (
        <div className="py-10">
          <h2 className="text-lg font-semibold">No problems match these filters</h2>
          <p className="mt-2 text-sm text-ink-2">Change the practice settings below.</p>
          {skipped.size > 0 && (
            <div className="mt-4">
              <Button variant="secondary" onClick={() => { const s = new Set<string>(); setSkipped(s); next(s) }}>
                Bring back skipped problems
              </Button>
            </div>
          )}
        </div>
      )}
      <PracticeSettings key={String(openSettings)} filters={filters} initiallyOpen={openSettings} onApply={setFilters} />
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
