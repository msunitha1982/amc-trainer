import { supabase } from './supabase.ts'

interface UnsavedResult {
  correct: boolean
  attempt_number: number
}

export async function checkUnsavedAnswer(
  ticket: string, problemId: string, version: number | null, choice: string, previousAttempts: number,
) {
  const { data, error } = await supabase.rpc('check_unsaved_answer', {
    p_ticket: ticket, p_problem_id: problemId, p_version: version, p_choice: choice, p_previous_attempt: previousAttempts,
  })
  if (error) throw error
  return data as UnsavedResult
}

export function revealUnsavedSolution(ticket: string, problemId: string, version: number | null) {
  return supabase.rpc('reveal_unsaved_solution', { p_ticket: ticket, p_problem_id: problemId, p_version: version })
}
