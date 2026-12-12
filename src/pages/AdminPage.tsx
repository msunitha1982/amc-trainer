import { useEffect, useMemo, useState } from 'react'
import { SegmentsView } from '../components/MathText.tsx'
import { Button, ErrorNote, inputCls, linkCls, PageTitle, Section, Spinner } from '../components/ui.tsx'
import { loadStatement } from '../lib/data.ts'
import { accountHref, href } from '../lib/router.ts'
import { useStore } from '../lib/store.tsx'
import { clearAvatarFiles, errorMessage, supabase } from '../lib/supabase.ts'
import { refLabel, testLabel, type ProblemMeta, type Statement } from '../lib/types.ts'

interface Daily {
  day: string
  problem_id: string | null
}

interface Account {
  id: string
  username: string
  joined: string
  protected: boolean
}

export function AdminPage() {
  const { authReady, isAdmin, session } = useStore()
  if (!authReady || isAdmin === undefined) return <Spinner label="Checking access" />
  if (!session) return <a className={linkCls} href={accountHref('admin')}>Sign in to access administration</a>
  if (!isAdmin) return <ErrorNote>Administrator access required.</ErrorNote>
  return (
    <div key={session.user.id} className="mx-auto max-w-2xl space-y-8">
      <PageTitle>Admin</PageTitle>
      <DailyEditor />
      <AccountManager />
    </div>
  )
}

function Preview({ problem }: { problem: ProblemMeta }) {
  const [statement, setStatement] = useState<Statement | null>()
  useEffect(() => {
    let active = true
    loadStatement(problem.id, problem.y)
      .then(data => { if (active) setStatement(data ?? null) })
      .catch(() => { if (active) setStatement(null) })
    return () => { active = false }
  }, [problem])
  if (statement === undefined) return <Spinner />
  return statement ? <SegmentsView segments={statement.s} /> : <ErrorNote>Preview unavailable.</ErrorNote>
}

function DailyEditor() {
  const { problems, byId, dataError } = useStore()
  const [daily, setDaily] = useState<Daily | null>(null)
  const [test, setTest] = useState('')
  const [id, setId] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const tests = useMemo(() => {
    const groups = new Map<string, { id: string; number: number }[]>()
    for (const problem of problems) {
      for (const ref of problem.tests) {
        const group = groups.get(ref.t) ?? []
        group.push({ id: problem.id, number: ref.n })
        groups.set(ref.t, group)
      }
    }
    for (const group of groups.values()) group.sort((a,b) => a.number - b.number)
    return groups
  }, [problems])

  useEffect(() => {
    const controller = new AbortController()
    supabase.rpc('get_daily_problem').abortSignal(controller.signal).then(({ data, error }) => {
      if (controller.signal.aborted) return
      if (error) setError(errorMessage(error))
      else setDaily(data)
    })
    return () => controller.abort()
  }, [])

  const selected = byId.get(id)
  const current = daily?.problem_id && byId.get(daily.problem_id)
  async function changeDaily() {
    if (!daily || busy || !selected || selected.id === daily.problem_id) return
    setBusy(true)
    setError('')
    setMessage('')
    const { data, error } = await supabase.rpc('admin_change_daily', {
      p_day: daily.day, p_current: daily.problem_id, p_problem: selected.id,
    })
    if (error) setError(errorMessage(error))
    else {
      setDaily(data)
      setMessage('Daily problem updated.')
    }
    setBusy(false)
  }

  return (
    <Section title="Daily problem" aside={<a className={linkCls + ' text-sm'} href={href('daily')}>View daily problem</a>}>
      <div className="space-y-4">
        {!daily && !error && <Spinner />}
        {daily && <p className="text-sm text-ink-2">{daily.day} Eastern · {current ? current.tests.map(refLabel).join(' / ') : daily.problem_id ?? 'No selection'}</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm">Contest
            <select className={inputCls + ' mt-1'} disabled={busy} value={test} onChange={e => {
              setTest(e.target.value)
              setId('')
              setMessage('')
            }}>
              <option value="">Select a contest</option>
              {[...tests.keys()].sort().reverse().map(t => <option key={t} value={t}>{testLabel(t)}</option>)}
            </select>
          </label>
          <label className="text-sm">Problem
            <select className={inputCls + ' mt-1'} disabled={busy || !test} value={id} onChange={e => {
              setId(e.target.value)
              setMessage('')
            }}>
              <option value="">Select a problem</option>
              {tests.get(test)?.map(item => <option key={item.id} value={item.id}>Problem {item.number}</option>)}
            </select>
          </label>
        </div>
        {selected && <Preview key={id} problem={selected} />}
        <Button disabled={busy || !daily || !selected || id === daily.problem_id} onClick={() => void changeDaily()}>
          {busy ? 'Updating…' : 'Set today’s problem'}
        </Button>
        {message && <p role="status" className="text-sm text-good">{message}</p>}
        {(error || dataError) && <ErrorNote>{error || dataError}</ErrorNote>}
      </div>
    </Section>
  )
}

function AccountManager() {
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [accounts, setAccounts] = useState<Account[] | null>(null)
  const [target, setTarget] = useState<Account | null>(null)
  const [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    supabase.rpc('admin_accounts', { p_search: search }).abortSignal(controller.signal).then(({ data, error }) => {
      if (controller.signal.aborted) return
      if (error) setError(errorMessage(error))
      else setAccounts(data)
    })
    return () => controller.abort()
  }, [search])

  async function remove() {
    if (!target || target.protected || busy || confirmation !== target.username) return
    setBusy(true)
    setError('')
    const params = { p_target: target.id, p_username: confirmation }
    try {
      const prepare = await supabase.rpc('admin_remove_account', { ...params, p_prepare: true })
      if (prepare.error) throw prepare.error
      const storageError = await clearAvatarFiles(target.id)
      if (storageError) throw storageError
      const result = await supabase.rpc('admin_remove_account', { ...params, p_prepare: false })
      if (result.error) throw result.error
      setAccounts(previous => previous?.filter(a => a.id !== target.id) ?? [])
      setMessage(target.username + ' was removed.')
      setTarget(null)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Section title="Accounts">
      <form className="flex items-end gap-2" onSubmit={event => {
        event.preventDefault()
        if (busy) return
        setTarget(null)
        setMessage('')
        if (query.trim() === search) return
        setAccounts(null)
        setError('')
        setSearch(query.trim())
      }}>
        <label className="min-w-0 flex-1 text-sm">Username or exact email
          <input type="search" className={inputCls + ' mt-1'} value={query} onChange={e => setQuery(e.target.value)}
            maxLength={254} autoComplete="off" disabled={busy} />
        </label>
        <Button type="submit" variant="secondary" disabled={busy}>Search</Button>
      </form>
      {message && <p role="status" className="mt-3 text-sm text-good">{message}</p>}
      {error && <div className="mt-3"><ErrorNote>{error}</ErrorNote></div>}
      {target ? (
        <div className="mt-5 space-y-4 rounded border border-bad bg-raised p-4 text-sm">
          <p>Removing <strong>{target.username}</strong> permanently deletes their account, progress, and hosted games.</p>
          <label className="block">Type <strong>{target.username}</strong> to confirm
            <input className={inputCls + ' mt-1'} autoComplete="off" disabled={busy} value={confirmation}
              onChange={e => setConfirmation(e.target.value)} />
          </label>
          <div className="flex flex-wrap gap-3">
            <Button disabled={busy || confirmation !== target.username} variant="danger" onClick={() => void remove()}>
              {busy ? 'Removing…' : 'Permanently remove account'}
            </Button>
            <Button disabled={busy} variant="secondary" onClick={() => setTarget(null)}>Cancel</Button>
          </div>
        </div>
      ) : (
        <>
          {!accounts && !error && <Spinner label="Loading accounts" />}
          {accounts?.length === 0 && <p className="mt-4 text-sm text-ink-2">No matching accounts.</p>}
          {accounts?.length === 25 && <p className="mt-3 text-sm text-ink-2">Showing the 25 most recent matches. Refine your search to see more.</p>}
          <ul className="mt-3 divide-y divide-line text-sm">
            {accounts?.map(account => (
              <li key={account.id} className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0 break-words">
                  <p className="font-medium">{account.username}</p>
                  <p className="text-xs text-ink-2">Joined {new Date(account.joined).toLocaleDateString()}</p>
                </div>
                {account.protected ? <span className="text-ink-2">Admin</span> : (
                  <Button variant="secondary" onClick={() => {
                    setTarget(account)
                    setConfirmation('')
                    setMessage('')
                    setError('')
                  }}>Remove</Button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </Section>
  )
}
