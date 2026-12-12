import { useRef, useState, type ReactNode } from 'react'
import { APP_NAME } from '../config.ts'
import { href } from '../lib/router.ts'
import { useStore } from '../lib/store.tsx'

const NAV = [
  ['practice', 'Practice'],
  ['practice?settings=1', 'Practice settings'],
  ['problems', 'Problem bank'],
  ['daily', 'Daily problem'],
] as const

const MORE = [
  ['challenges', 'Challenges'],
  ['leaderboard', 'Leaderboard'],
  ['friends', 'Friends'],
  ['about', 'About'],
] as const

function ThemeToggle() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'))
  return (
    <button
      type="button"
      className="py-2 text-left text-sm text-ink-2 hover:text-ink"
      onClick={() => {
        const next = !dark
        setDark(next)
        document.documentElement.classList.toggle('dark', next)
        try {
          localStorage.setItem('theme', next ? 'dark' : 'light')
        } catch {
          /* storage unavailable */
        }
      }}
    >
      {dark ? 'Switch to light mode' : 'Switch to dark mode'}
    </button>
  )
}

export function Layout({ active, children }: { active: string; children: ReactNode }) {
  const { profile, session } = useStore()
  const menu = useRef<HTMLDetailsElement>(null)
  const menuButton = useRef<HTMLElement>(null)
  const closeMenu = () => { if (menu.current) menu.current.open = false }
  const navLink = (path: string, label: string) => (
    <a
      key={path}
      href={href(path)}
      onClick={closeMenu}
      aria-current={active === path ? 'page' : undefined}
      className="block rounded-sm px-2 py-2 text-sm text-ink-2 hover:bg-bg hover:text-ink aria-[current=page]:font-semibold aria-[current=page]:text-ink"
    >
      {label}
    </a>
  )

  return (
    <div className="flex min-h-screen flex-col">
      <a
        href="#main"
        onClick={(event) => {
          event.preventDefault()
          document.getElementById('main')?.focus()
        }}
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:bg-raised focus:p-2"
      >
        Skip to content
      </a>
      <header className="border-b border-line">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-5">
          <a href={href('practice')} onClick={closeMenu} className="font-semibold tracking-tight">{APP_NAME}</a>
          <details
            key={active}
            ref={menu}
            className="relative z-10"
            onKeyDown={(event) => {
              if (event.key === 'Escape' && menu.current?.open) {
                closeMenu()
                menuButton.current?.focus()
              }
            }}
          >
            <summary ref={menuButton} className="flex min-h-11 cursor-pointer list-none items-center px-2 text-sm text-ink-2 hover:text-ink [&::-webkit-details-marker]:hidden">
              Menu
            </summary>
            <nav aria-label="Main" className="absolute right-0 top-full w-48 rounded border border-line-2 bg-raised p-2 shadow-sm">
              {NAV.map(([path, label]) => navLink(path, label))}
              {navLink('account', session ? 'Account' : 'Sign in')}
              {profile && navLink('u/' + encodeURIComponent(profile.username), 'Profile')}
              <details className="border-t border-line px-2">
                <summary className="cursor-pointer py-2 text-sm text-ink-2">More</summary>
                {MORE.map(([path, label]) => navLink(path, label))}
                <ThemeToggle />
              </details>
            </nav>
          </details>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-5xl flex-1 px-5 py-8 focus:outline-none sm:py-12">
        {children}
      </main>
    </div>
  )
}
