import { useRef, useState, type ReactNode } from 'react'
import { APP_NAME } from '../config.ts'
import { href } from '../lib/router.ts'
import { useStore } from '../lib/store.tsx'

const NAV = [
  ['practice', 'Practice'],
  ['challenges', 'Challenges'],
  ['daily', 'Daily Problem'],
  ['leaderboard', 'Leaderboard'],
] as const

const MORE = [
  ['problems', 'Problem bank'],
  ['friends', 'Friends'],
  ['about', 'About'],
] as const

function ThemeToggle() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'))
  const label = dark ? 'Switch to light mode' : 'Switch to dark mode'
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="grid min-h-11 min-w-11 place-items-center rounded-sm text-xl text-ink-2 hover:bg-raised hover:text-ink"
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
      <span aria-hidden="true">{dark ? '☀︎' : '☾'}</span>
    </button>
  )
}

export function Layout({ active, children }: { active: string; children: ReactNode }) {
  const { profile, session } = useStore()
  const menu = useRef<HTMLDetailsElement>(null)
  const menuButton = useRef<HTMLElement>(null)
  const closeMenu = () => { if (menu.current) menu.current.open = false }
  const navLink = (path: string, label: string, className = 'block rounded-sm px-2 py-2 hover:bg-bg') => (
    <a
      key={path}
      href={href(path)}
      onClick={closeMenu}
      aria-current={active === path ? 'page' : undefined}
      className={className + ' text-ink-2 hover:text-ink aria-[current=page]:font-semibold aria-[current=page]:text-ink'}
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
        <div className="mx-auto grid min-h-14 max-w-5xl grid-cols-[1fr_auto] items-center gap-x-2 px-3 sm:grid-cols-[auto_1fr_auto] sm:gap-x-6 sm:px-5">
          <a href={href('practice')} onClick={closeMenu} className="font-semibold tracking-tight">{APP_NAME}</a>
          <nav aria-label="Main" className="col-span-2 row-start-2 flex min-w-0 items-center justify-between gap-1 border-t border-line text-xs min-[360px]:text-sm sm:col-span-1 sm:row-start-1 sm:justify-start sm:gap-4 sm:border-0">
            {NAV.map(([path, label]) => navLink(path, label, 'flex min-h-11 items-center whitespace-nowrap underline-offset-4 aria-[current=page]:underline'))}
          </nav>
          <div className="col-start-2 row-start-1 flex items-center justify-self-end sm:col-start-3">
            <ThemeToggle />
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
              <nav aria-label="Additional pages" className="absolute right-0 top-full w-48 rounded border border-line-2 bg-raised p-2 text-sm shadow-sm">
                {navLink('account', session ? 'Account' : 'Sign in')}
                {profile && navLink('u/' + encodeURIComponent(profile.username), 'Profile')}
                <p className="mt-1 border-t border-line px-2 pt-2 text-xs font-medium text-ink-3">More</p>
                {MORE.map(([path, label]) => navLink(path, label))}
              </nav>
            </details>
          </div>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-5xl flex-1 px-5 py-8 focus:outline-none sm:py-12">
        {children}
      </main>
    </div>
  )
}
