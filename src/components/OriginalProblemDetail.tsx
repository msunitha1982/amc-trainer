import { SegmentsView } from './MathText.tsx'
import { OriginalProblemPractice, type SessionActions } from './OriginalProblemPractice.tsx'
import { displayOriginalProblemTitle } from '../lib/originalProblemTitle.ts'
import { tagLabel } from '../lib/taxonomy.ts'
import type { OriginalProblem, OriginalSummary } from '../lib/originalProblems.ts'

export function OriginalProblemMetadata({ problem }: { problem: OriginalSummary }) {
  return (
    <p className="mt-1 text-sm text-ink-2">
      {tagLabel(problem.primary_topic)} · AMC {problem.contests.join(' / ')} · Difficulty {problem.difficulty}/5
    </p>
  )
}

export function OriginalProblemDetail({ problem, sessionActions }: { problem: OriginalProblem; sessionActions?: SessionActions }) {
  return (
    <article>
      <h1 className="text-2xl font-semibold tracking-tight">{displayOriginalProblemTitle(problem.title)}</h1>
      <OriginalProblemMetadata problem={problem} />
      <div className="mt-6"><SegmentsView segments={problem.statement} /></div>
      <OriginalProblemPractice problemId={problem.problem_id} version={problem.version} choices={problem.choices} sessionActions={sessionActions} />
    </article>
  )
}
