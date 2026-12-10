import { readFileSync } from 'node:fs'
import { originalProblemDraftSql, validateOriginalProblems } from './lib/original-problems.ts'

const [file, mode, ...extra] = process.argv.slice(2)
if (!file || (mode && mode !== '--sql') || extra.length) {
  console.error('Usage: npx tsx scripts/import-original-problems.ts <drafts.json> [--sql]')
  process.exit(1)
}

try {
  const { drafts, errors } = validateOriginalProblems(JSON.parse(readFileSync(file, 'utf8')))
  if (errors.length) {
    console.error(errors.join('\n'))
    process.exit(1)
  }
  if (mode === '--sql') {
    process.stdout.write(originalProblemDraftSql(drafts))
  } else {
    console.log('Validated ' + drafts.length + ' original problem drafts.')
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
}
