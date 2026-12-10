import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { validateOriginalProblems } from '../scripts/lib/original-problems.ts'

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
