import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { validateOriginalProblems } from '../scripts/lib/original-problems.ts'
import { displayOriginalProblemTitle, parseOriginalProblemTitle } from '../src/lib/originalProblemTitle.ts'

const examples = JSON.parse(readFileSync(new URL('../supabase/seed/original-problems.json', import.meta.url), 'utf8'))

describe('original problem import', () => {
  it('validates the starter drafts and preserves choice order and inline math spacing', () => {
    const { drafts, errors } = validateOriginalProblems(examples)
    expect(errors).toEqual([])
    expect(drafts).toHaveLength(4)
    expect(drafts[1].statement).toEqual(examples[1].statement)
    expect(drafts[1].choices).toEqual(examples[1].choices)
    expect(drafts[1].hints).toEqual(examples[1].hints)
    expect(drafts.every((draft) => draft.ai_assisted && draft.development_only)).toBe(true)
  })

  it('accepts drafts without hints and rejects an invalid hint ladder', () => {
    const first = examples[0]
    const { drafts, errors } = validateOriginalProblems([
      { ...first, hints: undefined },
      { ...first, hints: [[], [], [], []] },
      { ...first, hints: [[]] },
    ])
    expect(drafts[0].hints).toEqual([])
    expect(errors).toEqual([
      'Row 2: hints must be an array of up to three hints',
      'Row 3: hint 1 must have 1 to 40 text or math segments',
    ])
  })

  it('parses structured contest titles and infers stable IDs', () => {
    const title = 'Bronze_2017_Contest_2_Problem_2'
    expect(parseOriginalProblemTitle(title)).toEqual({
      division: 'Bronze', year: 2017, contestNumber: 2, problemNumber: 2,
    })
    expect(displayOriginalProblemTitle(title)).toBe('Bronze 2017 · Contest 2 · Problem 2')

    const { drafts, errors } = validateOriginalProblems([{
      ...examples[0], title, problem_id: undefined, family_id: undefined,
    }])
    expect(errors).toEqual([])
    expect(drafts[0]).toMatchObject({
      title, problem_id: 'bronze-2017-contest-2-problem-2', family_id: 'bronze-2017-contest-2-problem-2',
    })
  })

  it('preserves explicit IDs and detects equivalent structured titles in one import', () => {
    const first = examples[0]
    const title = 'Senior_Bronze_2017_Contest_2_Problem_2'
    const { drafts, errors } = validateOriginalProblems([
      { ...first, title },
      { ...first, title, problem_id: undefined, family_id: undefined },
      { ...first, title: 'senior_bronze_2017_contest_02_problem_02', problem_id: undefined, family_id: undefined },
    ])
    expect(drafts[0]).toMatchObject({ problem_id: first.problem_id, family_id: first.family_id })
    expect(drafts[1].problem_id).toBe('senior-bronze-2017-contest-2-problem-2')
    expect(errors).toEqual(['Row 3: duplicate problem version senior-bronze-2017-contest-2-problem-2/1'])
  })

  it('leaves ordinary titles and invalid contest patterns as written', () => {
    for (const title of [examples[0].title, 'Bronze_2017_Contest_0_Problem_2', 'Bronze_2017_Contest_2_Problem_2_Notes']) {
      expect(parseOriginalProblemTitle(title)).toBeNull()
      expect(displayOriginalProblemTitle(title)).toBe(title)
    }
    const { errors } = validateOriginalProblems([{ ...examples[0], problem_id: undefined }])
    expect(errors).toEqual(['Row 1: problem_id must be nonempty text up to 80 characters'])
  })

  it('reports invalid rows and conflicting versions without hiding a valid revision', () => {
    const first = examples[0]
    const { drafts, errors } = validateOriginalProblems([
      first,
      first,
      { ...first, version: 2 },
      { ...first, origin: 'reference-only' },
      { ...first, correct_choice_id: 'absent' },
    ])
    expect(drafts.map((draft) => draft.version)).toEqual([1, 2])
    expect(errors).toEqual([
      'Row 2: duplicate problem version two-shed-locks/1',
      'Row 4: origin must be original and ai_assisted must be true or false',
      'Row 5: correct_choice_id must identify one of the five choices',
    ])
  })

  it('rejects malformed math and duplicate choice IDs and expressions', () => {
    const first = examples[0]
    const [a, b, ...others] = first.choices
    const { errors } = validateOriginalProblems([
      { ...first, statement: [{ t: 'math', v: '\\frac{', display: true }] },
      { ...first, choices: [a, { ...b, id: a.id }, ...others] },
      { ...first, choices: [a, { ...b, latex: ' ' + a.latex + ' ' }, ...others] },
    ])
    expect(errors).toEqual([
      'Row 1: statement segment 1 must contain valid LaTeX',
      'Row 2: choice IDs and formulas must be distinct',
      'Row 3: choice IDs and formulas must be distinct',
    ])
  })

  it('keeps unexpected editorial fields out of the public segments and choices', () => {
    const first = examples[0]
    const choices = first.choices.map((choice: { id: string; latex: string }) => ({
      ...choice, correct: true,
    }))
    const { drafts, errors } = validateOriginalProblems([{
      ...first,
      contests: ['12', '10'],
      statement: [{ t: 'math', v: '1+2', display: false, img: 'https://example.test/image' }],
      choices,
    }])
    expect(errors).toEqual([])
    expect(drafts[0].choices).toEqual(first.choices)
    expect(drafts[0].contests).toEqual(['10', '12'])
    expect(drafts[0].statement).toEqual([{ t: 'math', v: '1+2', display: false }])
  })
})
