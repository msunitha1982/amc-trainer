import { LETTERS, type Letter, type Statement } from '../lib/types.ts'
import { Formula } from './MathText.tsx'
import { cx } from './ui.tsx'

export function ArchiveChoices({ stmt, choice, onSelect, disabled, saved }: {
  stmt: Statement
  choice: Letter | null
  onSelect: (letter: Letter) => void
  disabled: boolean
  saved?: { choice: Letter; correct: boolean } | null
}) {
  return (
    <fieldset className="mt-6" disabled={disabled}>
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
              onClick={() => onSelect(L)}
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
  )
}
