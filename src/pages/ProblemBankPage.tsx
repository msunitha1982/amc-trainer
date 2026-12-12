import { useEffect, useState } from 'react'
import { OriginalProblemDetail, OriginalProblemMetadata } from '../components/OriginalProblemDetail.tsx'
import { OriginalPracticeFilters } from '../components/OriginalPracticeFilters.tsx'
import { Button, ErrorNote, Spinner } from '../components/ui.tsx'
import { displayOriginalProblemTitle } from '../lib/originalProblemTitle.ts'
import { href, navigate } from '../lib/router.ts'
import { supabase } from '../lib/supabase.ts'
import {
  loadOriginalProblem, originalPath, originalPracticePath, originalSummaryFields, readOriginalFilters,
  type OriginalProblem, type OriginalSummary,
} from '../lib/originalProblems.ts'

const pageSize = 20
type BankResult = { problems: OriginalSummary[] } | { problem: OriginalProblem | null } | { failed: true }

export function ProblemBankPage({ id, query }: { id?: string; query: URLSearchParams }) {
  const filters = readOriginalFilters(query)
  const { contest, topic } = filters
  const requestedPage = Number(query.get('page'))
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 && requestedPage <= 10000 ? requestedPage : 1
  const [result, setResult] = useState<BankResult | null>(null)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    const controller = new AbortController()

    async function load() {
      if (id) {
        const problem = await loadOriginalProblem(id, controller.signal)
        if (!controller.signal.aborted) setResult({ problem })
        return
      }

      const start = (page - 1) * pageSize
      let request = supabase.from('original_problem_versions').select(originalSummaryFields)
        .order('title').order('problem_id').range(start, start + pageSize)
      if (contest) request = request.contains('contests', [contest])
      if (topic) request = request.eq('primary_topic', topic)
      const { data, error } = await request.abortSignal(controller.signal)
      if (!controller.signal.aborted) setResult(error ? { failed: true } : { problems: data as OriginalSummary[] })
    }

    void load().catch(() => {
      if (!controller.signal.aborted) setResult({ failed: true })
    })
    return () => controller.abort()
  }, [contest, id, page, retry, topic])

  return (
    <div className="mx-auto max-w-3xl">
      {id ? (
        <a href={href(originalPath('problems', filters, page))} className="mb-5 inline-block text-sm text-accent underline underline-offset-4">
          Back to Problem Bank
        </a>
      ) : (
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Problem Bank</h1>
            <p className="mt-1 text-sm text-ink-2">Original problems for AMC practice</p>
          </div>
          {result && 'problems' in result && result.problems.length > 0 && (
            <a href={href(originalPracticePath(filters))} className="text-sm font-medium text-accent underline underline-offset-4">
              Practice this set
            </a>
          )}
          <div className="basis-full">
            <OriginalPracticeFilters filters={filters} onChange={(next) => navigate(originalPath('problems', next))} />
          </div>
        </div>
      )}

      {result === null && <Spinner label={id ? 'Loading problem' : 'Loading problems'} />}
      {result && 'failed' in result && (
        <div className="space-y-3">
          <ErrorNote>The Problem Bank is unavailable. Try again in a moment.</ErrorNote>
          <Button variant="secondary" onClick={() => { setResult(null); setRetry(retry + 1) }}>Retry</Button>
        </div>
      )}

      {result && 'problem' in result && (result.problem ? <OriginalProblemDetail problem={result.problem} /> : (
        <p className="text-ink-2">This problem is unavailable.</p>
      ))}

      {result && 'problems' in result && (
        <>
          {result.problems.length === 0 ? <p className="text-ink-2">No published problems on this page.</p> : (
            <ul className="divide-y divide-line border-y border-line">
              {result.problems.slice(0, pageSize).map((problem) => (
                <li key={problem.problem_id} className="py-4">
                  <a className="font-semibold text-ink hover:underline" href={href(originalPath('problems/' + encodeURIComponent(problem.problem_id), filters, page))}>
                    {displayOriginalProblemTitle(problem.title)}
                  </a>
                  <OriginalProblemMetadata problem={problem} />
                </li>
              ))}
            </ul>
          )}
          {(page > 1 || result.problems.length > pageSize) && (
            <nav aria-label="Problem Bank pages" className="mt-5 flex items-center gap-5 text-sm">
              {page > 1 && <a className="text-accent underline" href={href(originalPath('problems', filters, page - 1))}>Previous</a>}
              <span className="text-ink-2">Page {page}</span>
              {result.problems.length > pageSize && <a className="text-accent underline" href={href(originalPath('problems', filters, page + 1))}>Next</a>}
            </nav>
          )}
        </>
      )}
    </div>
  )
}
