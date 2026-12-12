import { useCallback, useEffect, useRef, useState } from 'react'
import { ArchiveChoices } from '../components/ArchiveChoices.tsx'
import { SegmentsView } from '../components/MathText.tsx'
import { Button, ErrorNote, inputCls, linkCls, Spinner } from '../components/ui.tsx'
import { loadStatement } from '../lib/data.ts'
import { formatRules, gameAction, signedChange, type Game, type GameAction } from '../lib/liveChallenges.ts'
import { accountHref, href, navigate } from '../lib/router.ts'
import { useStore } from '../lib/store.tsx'
import { errorMessage } from '../lib/supabase.ts'
import { refLabel, type Letter, type Statement } from '../lib/types.ts'

export function LiveGamePage({ code }: { code: string }) {
  const { authReady, canSaveProgress, session } = useStore()
  if (!authReady) return <Spinner />
  if (!canSaveProgress) return (
    <a href={accountHref('challenges/' + code)} className={linkCls}>
      {session ? 'Verify your email' : 'Sign in'} to join this game
    </a>
  )
  return <LiveGame key={session?.user.id} code={code} />
}

function LiveGame({ code }: { code: string }) {
  const [game, setGame] = useState<Game | null>(null)
  const [password, setPassword] = useState('')
  const [needsJoin, setNeedsJoin] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [networkError, setNetworkError] = useState('')
  const [copied, setCopied] = useState(false)
  const [serverOffset, setServerOffset] = useState(0)
  const sequence = useRef(0)
  const phase = game?.phase

  const receive = useCallback((data: Game, sent: number) => {
    if (data.code !== code) {
      navigate('challenges/' + data.code)
      return
    }
    const received = Date.now()
    setGame(data)
    setServerOffset(Date.parse(data.now) - (received + sent) / 2)
    setNetworkError('')
    setNeedsJoin(false)
  }, [code])

  // A late poll must never replace the result of a newer answer or ready check.
  useEffect(() => {
    if (needsJoin || busy || phase === 'finished' || phase === 'cancelled') return
    const controller = new AbortController()
    let timer: number
    async function poll() {
      const request = ++sequence.current
      const sent = Date.now()
      try {
        const data = await gameAction('state', code, {}, controller.signal)
        if (controller.signal.aborted || request !== sequence.current || !data) return
        receive(data, sent)
      } catch (err) {
        if (controller.signal.aborted || request !== sequence.current) return
        if ((err as { code?: string }).code === '42501') {
          setNeedsJoin(true)
          setGame(null)
          return
        }
        setNetworkError(errorMessage(err))
      }
      timer = window.setTimeout(poll, phase === 'playing' ? 1000 : 2500)
    }
    void poll()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [code, needsJoin, busy, phase, receive])

  async function act(action: GameAction, options = {}) {
    if (busy) return
    setBusy(true)
    setError('')
    const request = ++sequence.current
    const sent = Date.now()
    try {
      const data = await gameAction(action, code, options)
      if (request !== sequence.current) return
      if (action === 'leave') navigate('challenges')
      else if (data) receive(data, sent)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const me = game?.players.find(player => player.me)
  const finished = phase === 'finished'
  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <a className={linkCls + ' text-sm'} href={href('challenges')}>← Challenges</a>
      {error && <ErrorNote>{error}</ErrorNote>}
      {networkError && <ErrorNote>{networkError}</ErrorNote>}
      {needsJoin && (
        <form className="max-w-sm space-y-4" onSubmit={event => {
          event.preventDefault()
          void act('join', { password })
        }}>
          <h1 className="text-xl font-semibold">Join game {code}</h1>
          <label className="block text-sm">Game password (if required)
            <input type="password" autoComplete="off" maxLength={64} className={inputCls + ' mt-1'} value={password}
              onChange={e => setPassword(e.target.value)} />
          </label>
          <div className="flex gap-4">
            <Button type="submit" disabled={busy}>Join game</Button>
            <Button variant="quiet" disabled={busy} onClick={() => void act('watch', { password })}>Spectate</Button>
          </div>
        </form>
      )}
      {!game && !needsJoin && !networkError && <Spinner label="Connecting" />}
      {phase === 'cancelled' && <p>This game was cancelled or expired.</p>}
      {game && phase !== 'cancelled' && (
        <>
          {phase === 'waiting' && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h1 className="text-xl font-semibold">Game <span className="font-mono">{game.code}</span></h1>
                <Button variant="secondary" onClick={() => {
                  navigator.clipboard.writeText(location.href).then(() => setCopied(true)).catch(() => setError('Copy the game code above to invite someone.'))
                }}>{copied ? 'Link copied' : 'Copy invite link'}</Button>
              </div>
              <p className="text-sm text-ink-2">{formatRules(game.rules)} · {game.locked ? 'Password required' : 'Open'}
                {game.rules.spectators && ' · Spectators allowed'}</p>
              <p className="text-sm">One answer per round. Most correct wins.
                {game.rules.scoring === 'speed' ? ' Each correct answer earns 100 points plus up to 20 for speed. Points break ties.' : ' Ties are draws.'}
                {game.rules.ranked && ' A loss or forfeit can lower your challenge Elo.'}
              </p>
              <p role="status" className="text-sm text-ink-2">
                {game.count < game.rules.players
                  ? game.locked ? 'Waiting for invited players.' : 'Looking for players near your Elo…'
                  : 'The game starts when everyone is ready.'}
              </p>
            </>
          )}
          {phase === 'playing' && (
            <div>
              <div className="flex items-baseline justify-between gap-3">
                <h1 className="font-semibold">Problem {game.round} of {game.rules.rounds}</h1>
                <RoundClock game={game} offset={serverOffset} />
              </div>
              {me && !game.question && game.round > 1 && (
                <p role="status" className="mt-4 text-sm text-ink-2">
                  Last round · {game.previous ? (game.previous.correct ? 'Correct' : 'Incorrect') : 'Time expired'} · {game.previous?.points ?? 0} pts
                </p>
              )}
              {game.question && (
                <LiveQuestion key={game.round} id={game.question} submitted={game.choice} spectator={!me || me.forfeited}
                  busy={busy} onAnswer={choice => void act('answer', { choice, round: game.round })} />
              )}
            </div>
          )}
          {finished && (
            <div>
              <h1 className="text-2xl font-semibold">{game.winner ? game.winner + ' wins' : 'Draw'}</h1>
              {me && me.delta !== null && <p className="mt-2">Challenge Elo {me.elo} → {me.elo + me.delta} ({signedChange(me.delta)})</p>}
              <p className="mt-2 text-sm text-ink-2">{formatRules(game.rules)}</p>
            </div>
          )}
          <ul className="divide-y divide-line border-y border-line text-sm">
            {game.players.map(player => (
              <li key={player.name} className="flex items-center justify-between gap-3 py-3">
                <span className="min-w-0 break-words">{player.name}{player.me && ' (you)'} <span className="text-ink-2">· {player.elo} Elo</span></span>
                <span className="text-right tabular-nums">
                  {phase === 'waiting' ? (player.ready ? 'Ready' : 'Waiting') : (
                    <>{player.forfeited && 'Forfeit · '}{player.correct} correct · {player.points} pts
                      {phase === 'playing' && player.submitted && ' · Answered'}</>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {me && !me.forfeited && !finished && (
            <div className="flex gap-4">
              {phase === 'waiting' && <Button disabled={busy || me.ready} onClick={() => void act('ready')}>
                {me.ready ? 'Ready ✓' : 'Ready'}
              </Button>}
              <Button variant="quiet" disabled={busy} onClick={() => {
                if (phase === 'waiting' || window.confirm('Leave this game? Leaving during play counts as a forfeit.')) void act('leave')
              }}>Leave game</Button>
            </div>
          )}
          {!me && <p className="text-sm text-ink-2">Spectating</p>}
          {finished && me && <GameReview game={game} />}
          {finished && <Button onClick={() => navigate('challenges')}>Back to lobby</Button>}
        </>
      )}
    </div>
  )
}

function RoundClock({ game, offset }: { game: Game; offset: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 200)
    return () => clearInterval(timer)
  }, [])
  const target = game.question ? game.deadline : game.starts
  if (!target) return null
  const seconds = Math.max(0, Math.ceil((Date.parse(target) - now - offset) / 1000))
  return <span role="timer" className="text-sm tabular-nums text-ink-2">
    {game.question ? seconds + 's left' : seconds ? 'Starts in ' + seconds + 's' : 'Loading problem…'}
  </span>
}

function LiveQuestion({ id, submitted, spectator, busy, onAnswer }: {
  id: string
  submitted: Letter | null
  spectator: boolean
  busy: boolean
  onAnswer: (choice: Letter) => void
}) {
  const { byId, problems } = useStore()
  const meta = byId.get(id)
  const [statement, setStatement] = useState<Statement | null>(null)
  const [choice, setChoice] = useState<Letter | null>(null)
  const [failed, setFailed] = useState(false)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    if (!meta) return
    let alive = true
    loadStatement(id, meta.y).then(data => {
      if (!alive) return
      if (data) setStatement(data)
      else setFailed(true)
    }).catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [id, meta, reload])

  if (failed || (!meta && problems.length)) return (
    <div className="mt-4 space-y-2">
      <ErrorNote>Could not load this problem.</ErrorNote>
      <Button variant="secondary" onClick={() => { setFailed(false); setReload(n => n + 1) }}>Retry</Button>
    </div>
  )
  if (!statement) return <Spinner label="Loading problem" />
  return (
    <article className="mt-5">
      <SegmentsView segments={statement.s} />
      <ArchiveChoices stmt={statement} choice={submitted ?? choice} onSelect={setChoice} disabled={busy || !!submitted || spectator} />
      {!spectator && (
        <div className="mt-5">
          {submitted ? <p role="status">Answer {submitted} locked in.</p> :
            <Button disabled={!choice || busy} onClick={() => choice && onAnswer(choice)}>Submit answer</Button>}
        </div>
      )}
    </article>
  )
}

function GameReview({ game }: { game: Game }) {
  const { byId } = useStore()
  return (
    <section>
      <h2 className="mb-2 font-semibold">Your answers</h2>
      <ol className="space-y-2 text-sm">
        {game.review?.map(item => {
          const meta = byId.get(item.id)
          return <li key={item.id} className="flex justify-between gap-2">
            <span>{meta ? refLabel(meta.tests[0]) : item.id}</span>
            <span>{item.choice ? item.choice + (item.correct ? ' · Correct' : ' · Incorrect') : 'Unanswered'} · {item.points ?? 0} pts</span>
          </li>
        })}
      </ol>
    </section>
  )
}
