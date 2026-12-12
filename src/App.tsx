import { useEffect } from 'react'
import { Layout } from './components/Layout.tsx'
import { APP_NAME } from './config.ts'
import { useRoute } from './lib/router.ts'
import { AboutPage } from './pages/AboutPage.tsx'
import { AccountPage } from './pages/AccountPage.tsx'
import { AdminPage } from './pages/AdminPage.tsx'
import { ChallengePlayPage } from './pages/ChallengePlayPage.tsx'
import { ChallengesPage } from './pages/ChallengesPage.tsx'
import { DailyPage } from './pages/DailyPage.tsx'
import { FriendsPage } from './pages/FriendsPage.tsx'
import { LiveGamePage } from './pages/LiveGamePage.tsx'
import { LeaderboardPage } from './pages/LeaderboardPage.tsx'
import { OriginalPracticePage } from './pages/OriginalPracticePage.tsx'
import { PracticePage } from './pages/PracticePage.tsx'
import { ProblemBankPage } from './pages/ProblemBankPage.tsx'
import { ProblemPage } from './pages/ProblemPage.tsx'
import { ProfilePage } from './pages/ProfilePage.tsx'

const TITLES: Record<string, string> = {
  admin: 'Admin',
  practice: 'Practice', daily: 'Daily problem', challenges: 'Challenges', c: 'Challenge', leaderboard: 'Leaderboards',
  friends: 'Friends', account: 'Account', about: 'About', u: 'Profile', p: 'Problem', problems: 'Problem Bank', learn: 'Practice',
}

export default function App() {
  const route = useRoute()
  const [page = 'practice', arg] = route.parts
  const settings = page === 'practice' && route.query.get('settings') === '1'
  const original = page === 'learn' || (page === 'practice' && !settings && route.query.get('set') === 'original')
  useEffect(() => {
    const t = page === 'u' && arg ? arg : TITLES[page]
    document.title = t ? `${t} · ${APP_NAME}` : APP_NAME
  }, [page, arg])

  let body
  switch (page) {
    case 'practice':
    case 'learn':
      body = original
        ? <OriginalPracticePage key={route.query.toString()} query={route.query} />
        : <PracticePage route={route} />
      break
    case 'daily': body = <DailyPage />; break
    case 'challenges': body = arg ? <LiveGamePage key={arg} code={arg} /> : <ChallengesPage />; break
    case 'c': body = arg ? <ChallengePlayPage id={arg} /> : <ChallengesPage />; break
    case 'leaderboard': body = <LeaderboardPage />; break
    case 'friends': body = <FriendsPage route={route} />; break
    case 'account': body = <AccountPage route={route} />; break
    case 'admin': body = <AdminPage />; break
    case 'about': body = <AboutPage />; break
    case 'u': body = arg ? <ProfilePage username={arg} /> : <AccountPage route={route} />; break
    case 'p': body = arg ? <ProblemPage id={arg} /> : <PracticePage route={route} />; break
    case 'problems': body = <ProblemBankPage key={JSON.stringify([arg, route.query.toString()])} id={arg} query={route.query} />; break
    default: body = <PracticePage route={route} />
  }
  const active = original || page === 'p' ? 'practice' : page === 'c' ? 'challenges' : page
  return <Layout active={active}>{body}</Layout>
}
