import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { defaultGame, formatRules, gameAction, getLobby, signedChange, type GameRules, type Lobby, type Room } from '../lib/liveChallenges.ts'
import { BANDS } from '../lib/rating.ts'
import { accountHref, href, navigate } from '../lib/router.ts'
import { useStore } from '../lib/store.tsx'
import { errorMessage } from '../lib/supabase.ts'
import { Button, ErrorNote, inputCls, linkCls, Spinner } from './ui.tsx'

function Setting({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid gap-1.5 text-sm text-ink-2">{label}{children}</label>
}

function GameSettings({ rules, setRules, password, setPassword, solved }: {
  rules: GameRules
  setRules: (next: GameRules) => void
  password: string
  setPassword: (next: string) => void
  solved: number
}) {
  const allowRated = rules.players === 2 && !password && solved >= 10
  return (
    <>
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
        <Setting label="Players">
          <select className={inputCls} value={rules.players} onChange={(e) => {
            const players = Number(e.target.value)
            setRules({ ...rules, players, ranked: players === 2 && rules.ranked })
          }}>
            {[2, 3, 4, 5, 6].map(n => <option key={n}>{n}</option>)}
          </select>
        </Setting>
        <Setting label="Problems">
          <select className={inputCls} value={rules.rounds} onChange={e => setRules({ ...rules, rounds: Number(e.target.value) })}>
            {[3, 5, 7, 10, 15, 25].map(n => <option key={n}>{n}</option>)}
          </select>
        </Setting>
        <Setting label="Time per problem">
          <select className={inputCls} value={rules.seconds} onChange={e => setRules({ ...rules, seconds: Number(e.target.value) })}>
            {[30, 60, 90, 120, 180, 300, 480].map(n => <option key={n} value={n}>{n} seconds</option>)}
          </select>
        </Setting>
        <Setting label="Contest">
          <select className={inputCls} value={rules.contest} onChange={e => setRules({ ...rules, contest: e.target.value as GameRules['contest'] })}>
            <option value="both">AMC 10 &amp; 12</option><option value="10">AMC 10</option><option value="12">AMC 12</option>
          </select>
        </Setting>
        <Setting label="Difficulty">
          <select className={inputCls} value={rules.difficulty} onChange={e => setRules({ ...rules, difficulty: e.target.value as GameRules['difficulty'] })}>
            <option value="all">Mixed</option>
            {BANDS.map(band => <option key={band.id} value={band.id}>{band.label}</option>)}
          </select>
        </Setting>
        <Setting label="Scoring">
          <select className={inputCls} value={rules.scoring} onChange={e => setRules({ ...rules, scoring: e.target.value as GameRules['scoring'] })}>
            <option value="speed">Speed bonus</option><option value="accuracy">Accuracy only</option>
          </select>
        </Setting>
      </div>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <Setting label="Game password (optional)">
          <input type="password" maxLength={64} autoComplete="new-password" value={password} placeholder="Open game"
            className={inputCls} onChange={e => {
              setPassword(e.target.value)
              if (e.target.value && rules.ranked) setRules({ ...rules, ranked: false })
            }} />
        </Setting>
        <label className="flex h-9 items-center gap-2 text-sm">
          <input type="checkbox" checked={rules.spectators} onChange={e => setRules({ ...rules, spectators: e.target.checked })} />
          Allow spectators
        </label>
        <label className="flex h-9 items-center gap-2 text-sm">
          <input type="checkbox" checked={rules.ranked} disabled={!allowRated} onChange={e => setRules({ ...rules, ranked: e.target.checked })} />
          Rated
        </label>
      </div>
      <p className="text-sm text-ink-2">
        {password ? 'Share the game code and password with your players.' : 'Open games automatically look for players near your Elo, favoring slightly stronger opponents.'}
        {!allowRated && ' Rated games require 10 practice solves and two players in an open game.'}
      </p>
    </>
  )
}

export function GameLobby() {
  const { canSaveProgress, session } = useStore()
  const [lobby, setLobby] = useState<Lobby | null>(null)
  const [mode, setMode] = useState<'create' | 'join' | 'watch' | null>(null)
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [rules, setRules] = useState(defaultGame)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')

  useEffect(() => {
    if (!canSaveProgress) return
    const controller = new AbortController()
    let timer: number
    async function refresh() {
      try {
        const data = await getLobby(controller.signal)
        if (controller.signal.aborted) return
        setLobby(data)
        setLoadError('')
      } catch (err) {
        if (!controller.signal.aborted) setLoadError(errorMessage(err))
      }
      if (!controller.signal.aborted) timer = window.setTimeout(refresh, 6000)
    }
    void refresh()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [canSaveProgress])

  function open(next: typeof mode, room?: Room) {
    setMode(next)
    setCode(room?.code ?? '')
    setPassword('')
    setError('')
    if (next === 'create') setRules(defaultGame)
  }

  async function enter(action: 'create' | 'join' | 'watch', roomCode: string, secret: string, settings = rules) {
    if (busy) return
    setError('')
    setBusy(true)
    try {
      const game = await gameAction(action, roomCode.trim() || null, { rules: settings, password: secret })
      if (game) navigate('challenges/' + game.code)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (mode) void enter(mode, code, password)
  }

  const join = (room: Room, action: 'join' | 'watch') => {
    if (room.locked) open(action, room)
    else void enter(action, room.code, '')
  }
  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Challenges</h1>
        {lobby && <span className="text-sm text-ink-2">Challenge Elo <strong className="text-ink">{lobby.elo}</strong>
          {lobby.games < 10 && ' · Provisional (' + lobby.games + '/10)'}
        </span>}
      </div>
      {!canSaveProgress && (
        <p className="text-sm text-ink-2">
          <a className={linkCls} href={accountHref('challenges')}>{session ? 'Verify your email' : 'Sign in'}</a> to join live games and track your challenge Elo.
        </p>
      )}
      {loadError && <ErrorNote>{loadError}</ErrorNote>}
      {canSaveProgress && !lobby && !loadError && <Spinner label="Loading games" />}
      {lobby?.current ? (
        <Button onClick={() => navigate('challenges/' + lobby.current)}>Rejoin game</Button>
      ) : (
        <div className="flex flex-wrap gap-3">
          {lobby && <Button disabled={busy} onClick={() => void enter('create', '', '', defaultGame)}>Find game</Button>}
          <Button disabled={busy} variant={lobby ? 'secondary' : 'primary'} onClick={() => open('create')}>Create game</Button>
          <Button disabled={busy} variant="secondary" onClick={() => open('join')}>Join by code</Button>
        </div>
      )}
      {lobby && !mode && !lobby.current && (
        <p className="text-sm text-ink-2">Find game pairs you for a casual duel with 5 mixed AMC problems and 2 minutes each.</p>
      )}
      {mode && !lobby?.current && (
        <form onSubmit={submit} className="space-y-5 border-y border-line py-5">
          {mode === 'create' ? (
            <GameSettings rules={rules} setRules={setRules} password={password} setPassword={setPassword} solved={lobby?.solved ?? 0} />
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              <Setting label="Game code">
                <input className={inputCls} required value={code} maxLength={10} autoCapitalize="characters"
                  onChange={e => setCode(e.target.value.toUpperCase())} />
              </Setting>
              <Setting label="Game password (if required)">
                <input className={inputCls} type="password" autoComplete="off" value={password} maxLength={64} onChange={e => setPassword(e.target.value)} />
              </Setting>
            </div>
          )}
          <div className="flex items-center gap-4">
            {canSaveProgress ? (
              <Button type="submit" disabled={busy}>
                {busy ? 'Connecting…' : mode === 'create' ? 'Open game' : mode === 'watch' ? 'Spectate' : 'Join game'}
              </Button>
            ) : <a href={accountHref('challenges')} className={linkCls}>{session ? 'Verify email' : 'Sign in to play'}</a>}
            <Button variant="quiet" disabled={busy} onClick={() => open(null)}>Cancel</Button>
          </div>
        </form>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
      {lobby && (
        <div>
          <h2 className="mb-2 font-semibold">Live games</h2>
          {lobby.rooms.length === 0 && <p className="text-sm text-ink-2">No games are open yet.</p>}
          <ul className="divide-y divide-line">
            {lobby.rooms.map(room => (
              <li key={room.code} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                <div className="space-y-1">
                  <p><strong>{room.host}</strong> · {room.elo} Elo · {room.count}/{room.rules.players} players
                    {room.locked && ' · Password'}{room.phase === 'playing' && ' · In progress'}
                  </p>
                  <p className="text-ink-2">{formatRules(room.rules)}</p>
                </div>
                {lobby.current !== room.code && <div className="flex gap-3">
                  {room.rules.spectators && <Button variant="quiet" disabled={busy} onClick={() => join(room, 'watch')}>Spectate</Button>}
                  {room.phase === 'waiting' && room.count < room.rules.players && !lobby.current &&
                    <Button variant="secondary" onClick={() => join(room, 'join')} disabled={busy}>Join</Button>}
                </div>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!!lobby?.recent.length && (
        <details className="border-t border-line pt-4 text-sm">
          <summary className="w-fit cursor-pointer font-medium">Recent games</summary>
          {lobby.recent.map(room => (
            <a key={room.code} className="mt-3 block hover:underline" href={href('challenges/' + room.code)}>
              {room.host} · {room.code} · {room.correct}/{room.rules.rounds} correct
              {room.delta !== null && ' · ' + signedChange(room.delta) + ' Elo'}
            </a>
          ))}
        </details>
      )}
    </section>
  )
}
