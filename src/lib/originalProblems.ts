import { supabase } from './supabase.ts'
import { ALL_TAGS } from './taxonomy.ts'
import type { Segment } from './types.ts'

export const originalSummaryFields = 'problem_id,version,title,primary_topic,contests,difficulty'

export interface OriginalSummary {
  problem_id: string
  version: number
  title: string
  primary_topic: string
  contests: ('10' | '12')[]
  difficulty: number
}

export interface OriginalProblem extends OriginalSummary {
  statement: Segment[]
  choices: { id: string; latex: string }[]
}

export interface OriginalFilters {
  contest: '' | '10' | '12'
  topic: string
}

export function readOriginalFilters(query: URLSearchParams): OriginalFilters {
  const contest = query.get('contest')
  const topic = query.get('topic') ?? ''
  return {
    contest: contest === '10' || contest === '12' ? contest : '',
    topic: ALL_TAGS.includes(topic) ? topic : '',
  }
}

export function originalPath(path: string, { contest, topic }: OriginalFilters, page = 1) {
  const query = new URLSearchParams()
  if (contest) query.set('contest', contest)
  if (topic) query.set('topic', topic)
  if (page > 1) query.set('page', String(page))
  return query.size ? path + '?' + query : path
}

export function originalPracticePath(filters: OriginalFilters) {
  const path = originalPath('practice', filters)
  return path + (path.includes('?') ? '&' : '?') + 'set=original'
}

export async function loadOriginalProblem(id: string, signal: AbortSignal, version?: number) {
  let request = supabase.from('original_problem_versions')
    .select(originalSummaryFields + ',statement,choices').eq('problem_id', id)
  if (version !== undefined) request = request.eq('version', version)
  const { data, error } = await request.abortSignal(signal).maybeSingle()
  if (error) throw error
  return data as OriginalProblem | null
}
