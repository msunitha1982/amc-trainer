import type { OriginalFilters } from '../lib/originalProblems.ts'
import { MAJOR_TOPICS, TOPICS } from '../lib/taxonomy.ts'

const selectClass = 'h-9 max-w-full rounded-[3px] border border-line-2 bg-raised px-2 text-ink'

export function OriginalPracticeFilters({ filters, onChange }: {
  filters: OriginalFilters
  onChange: (next: OriginalFilters) => void
}) {
  return (
    <div className="flex flex-wrap gap-4">
      <label className="flex max-w-full flex-wrap items-center gap-2 text-sm text-ink-2">
        Contest
        <select className={selectClass} value={filters.contest} onChange={(event) => {
          const contest = event.target.value
          onChange({ ...filters, contest: contest === '10' || contest === '12' ? contest : '' })
        }}>
          <option value="">Both contests</option>
          <option value="10">AMC 10</option>
          <option value="12">AMC 12</option>
        </select>
      </label>
      <label className="flex max-w-full flex-wrap items-center gap-2 text-sm text-ink-2">
        Topic
        <select className={selectClass} value={filters.topic} onChange={(event) => onChange({ ...filters, topic: event.target.value })}>
          <option value="">All topics</option>
          {MAJOR_TOPICS.map((major) => (
            <optgroup key={major} label={TOPICS[major].label}>
              {Object.entries(TOPICS[major].subs).map(([slug, label]) => (
                <option key={slug} value={major + '.' + slug}>{label}</option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
    </div>
  )
}
