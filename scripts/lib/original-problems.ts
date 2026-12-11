import katex from 'katex'
import { katexOptions } from '../../src/lib/katex.ts'
import { parseOriginalProblemTitle } from '../../src/lib/originalProblemTitle.ts'
import { ALL_TAGS } from '../../src/lib/taxonomy.ts'

type DraftSegment = { t: 'text'; v: string } | { t: 'math'; v: string; display: boolean }

interface Draft {
  problem_id: string
  version: number
  family_id: string
  title: string
  primary_topic: string
  contests: string[]
  difficulty: number
  statement: DraftSegment[]
  choices: { id: string; latex: string }[]
  origin: 'original'
  authorship: string
  ai_assisted: boolean
  development_only: boolean
  correct_choice_id: string
  hints: DraftSegment[][]
  solution: DraftSegment[]
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(field + ' must be an object')
  return value as Record<string, unknown>
}

function string(value: unknown, field: string, limit: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || value.includes('\0')) {
    throw new Error(field + ' must be nonempty text up to ' + limit + ' characters')
  }
  return value.trim()
}

function slug(value: unknown, field: string): string {
  const id = string(value, field, 80)
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) throw new Error(field + ' must be a lowercase slug')
  return id
}

function integer(value: unknown, field: string, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(field + ' must be an integer from 1 to ' + max)
  }
  return value
}

function latex(value: unknown, field: string, display = false): string {
  const formula = string(value, field, 1000)
  try {
    katex.renderToString(formula, { ...katexOptions(display), maxExpand: 100, maxSize: 20 })
  } catch {
    throw new Error(field + ' must contain valid LaTeX')
  }
  return formula
}

function segments(value: unknown, field: string): DraftSegment[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 40) {
    throw new Error(field + ' must have 1 to 40 text or math segments')
  }
  return value.map((item, index) => {
    const label = field + ' segment ' + (index + 1)
    const part = record(item, label)
    if (part.t === 'text') {
      string(part.v, label, 4000)
      // Keep whitespace between prose and adjacent inline formulas.
      return { t: 'text', v: part.v as string }
    }
    if (part.t !== 'math' || typeof part.display !== 'boolean') {
      throw new Error(label + ' must be text or math with a display setting')
    }
    return { t: 'math', v: latex(part.v, label, part.display), display: part.display }
  })
}

function validateDraft(value: unknown): Draft {
  const row = record(value, 'problem')
  if (row.origin !== 'original' || typeof row.ai_assisted !== 'boolean') {
    throw new Error('origin must be original and ai_assisted must be true or false')
  }
  if (row.development_only !== undefined && typeof row.development_only !== 'boolean') {
    throw new Error('development_only must be true or false when provided')
  }
  const primaryTopic = string(row.primary_topic, 'primary_topic', 80)
  if (!ALL_TAGS.includes(primaryTopic)) throw new Error('primary_topic must be an existing subtopic')

  const contests = row.contests
  if (!Array.isArray(contests) || !contests.length || new Set(contests).size !== contests.length ||
    contests.some((contest) => contest !== '10' && contest !== '12')) {
    throw new Error('contests must contain AMC 10, AMC 12, or both as "10" and "12"')
  }

  if (!Array.isArray(row.choices) || row.choices.length !== 5) throw new Error('exactly five choices are required')
  const choices = row.choices.map((value, index) => {
    const label = 'choice ' + (index + 1)
    const choice = record(value, label)
    return { id: slug(choice.id, label + ' id'), latex: latex(choice.latex, label) }
  })
  if (new Set(choices.map((choice) => choice.id)).size !== 5 ||
    new Set(choices.map((choice) => choice.latex)).size !== 5) {
    throw new Error('choice IDs and formulas must be distinct')
  }
  const correctChoice = slug(row.correct_choice_id, 'correct_choice_id')
  if (!choices.some((choice) => choice.id === correctChoice)) {
    throw new Error('correct_choice_id must identify one of the five choices')
  }
  const hints = row.hints === undefined ? [] : row.hints
  if (!Array.isArray(hints) || hints.length > 3) throw new Error('hints must be an array of up to three hints')

  const title = string(row.title, 'title', 100)
  const titleParts = parseOriginalProblemTitle(title)
  const inferredId = titleParts
    ? `${titleParts.division.toLowerCase().replaceAll(' ', '-')}-${titleParts.year}-contest-${titleParts.contestNumber}-problem-${titleParts.problemNumber}`
    : undefined
  const problemId = slug(row.problem_id === undefined ? inferredId : row.problem_id, 'problem_id')

  return {
    problem_id: problemId,
    version: integer(row.version, 'version', 2147483647),
    family_id: slug(row.family_id === undefined && titleParts ? problemId : row.family_id, 'family_id'),
    title,
    primary_topic: primaryTopic,
    contests: [...contests].sort(),
    difficulty: integer(row.difficulty, 'difficulty', 5),
    statement: segments(row.statement, 'statement'),
    choices,
    origin: row.origin,
    authorship: string(row.authorship, 'authorship', 200),
    ai_assisted: row.ai_assisted,
    development_only: row.development_only ?? false,
    correct_choice_id: correctChoice,
    hints: hints.map((hint, index) => segments(hint, 'hint ' + (index + 1))),
    solution: segments(row.solution, 'solution'),
  }
}

export function validateOriginalProblems(input: unknown): { drafts: Draft[]; errors: string[] } {
  if (!Array.isArray(input) || input.length === 0 || input.length > 500) {
    return { drafts: [], errors: ['Provide a JSON array of 1 to 500 drafts.'] }
  }
  const drafts: Draft[] = []
  const errors: string[] = []
  const versions = new Set<string>()
  input.forEach((item, index) => {
    try {
      const draft = validateDraft(item)
      const key = draft.problem_id + '/' + draft.version
      if (versions.has(key)) throw new Error('duplicate problem version ' + key)
      versions.add(key)
      drafts.push(draft)
    } catch (err) {
      errors.push('Row ' + (index + 1) + ': ' + (err instanceof Error ? err.message : String(err)))
    }
  })
  return { drafts, errors }
}

/** One transaction stages validated content. A conflict rolls back the complete file. */
export function originalProblemDraftSql(drafts: Draft[]): string {
  const payload = Buffer.from(JSON.stringify(drafts)).toString('base64')
  return String.raw`\set ON_ERROR_STOP on
begin;
with drafts as (
  select * from jsonb_to_recordset(convert_from(decode('${payload}', 'base64'), 'UTF8')::jsonb)
  as d(problem_id text, version integer, family_id text, title text, primary_topic text,
    contests text[], difficulty integer, statement jsonb, choices jsonb, origin text, authorship text,
    ai_assisted boolean, development_only boolean, correct_choice_id text, hints jsonb, solution jsonb)
), staged as (
  insert into public.original_problem_versions
    (problem_id, version, family_id, title, primary_topic, contests, difficulty, statement, choices)
  select problem_id, version, family_id, title, primary_topic, contests, difficulty, statement, choices from drafts
  returning problem_id, version
)
insert into private.original_problem_reviews
  (problem_id, version, origin, authorship, ai_assisted, development_only, correct_choice_id, hints, solution)
select problem_id, version, origin, authorship, ai_assisted, development_only, correct_choice_id, hints, solution
from drafts join staged using (problem_id, version);
commit;
`
}
