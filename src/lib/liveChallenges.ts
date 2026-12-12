import { supabase } from './supabase.ts'
import type { Letter } from './types.ts'

export interface GameRules {
  players: number
  rounds: number
  seconds: number
  contest: '10' | '12' | 'both'
  difficulty: 'all' | 'warmup' | 'medium' | 'hard' | 'boss'
  scoring: 'accuracy' | 'speed'
  ranked: boolean
  spectators: boolean
}

export const defaultGame: GameRules = {
  players: 2, rounds: 5, seconds: 120, contest: 'both',
  difficulty: 'all', scoring: 'speed', ranked: false, spectators: false,
}

export interface Room {
  code: string
  host: string
  elo: number
  rules: GameRules
  locked: boolean
  phase: 'waiting' | 'playing' | 'finished' | 'cancelled'
  count: number
}

export interface Lobby {
  elo: number
  games: number
  solved: number
  current: string | null
  rooms: Room[]
  recent: (Room & { correct: number; delta: number | null })[]
}

export interface Player {
  name: string
  me: boolean
  ready: boolean
  submitted: boolean
  forfeited: boolean
  elo: number
  points: number
  correct: number
  delta: number | null
}

export interface Game extends Room {
  now: string
  starts: string | null
  deadline: string | null
  round: number
  question: string | null
  choice: Letter | null
  previous: { correct: boolean; points: number } | null
  winner: string | null
  rated: boolean
  players: Player[]
  review: { id: string; choice: Letter | null; correct: boolean | null; points: number | null }[] | null
}

export type GameAction = 'create' | 'join' | 'watch' | 'state' | 'ready' | 'answer' | 'leave'

export async function getLobby(signal: AbortSignal): Promise<Lobby> {
  const { data, error } = await supabase.rpc('live_challenge', { p_action: 'lobby' }).abortSignal(signal)
  if (error) throw error
  return data
}

export async function gameAction(
  action: GameAction, code: string | null, options: Record<string, unknown> = {}, signal?: AbortSignal,
): Promise<Game | null> {
  const request = supabase.rpc('live_challenge', { p_action: action, p_code: code, p_options: options })
  if (signal) request.abortSignal(signal)
  const { data, error } = await request
  if (error) throw error
  return data
}

export function formatRules(rules: GameRules) {
  const contest = rules.contest === 'both' ? 'AMC 10/12' : 'AMC ' + rules.contest
  const level = rules.difficulty === 'all' ? 'Mixed' : rules.difficulty === 'warmup' ? 'Warm-up' : rules.difficulty
  return [contest, level, rules.rounds + ' problems', rules.seconds + 's each',
    rules.scoring === 'speed' ? 'Speed bonus' : 'Accuracy', rules.ranked ? 'Rated' : 'Casual'].join(' · ')
}

export const signedChange = (delta: number) => (delta > 0 ? '+' : '') + delta
