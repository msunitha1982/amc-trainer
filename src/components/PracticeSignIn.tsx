import { accountHref, practiceReturnPath } from '../lib/router.ts'
import { useStore } from '../lib/store.tsx'

export function PracticeSignIn({ archiveProblemId, quiet = false }: { archiveProblemId?: string; quiet?: boolean }) {
  const { session } = useStore()
  const currentPage = practiceReturnPath(window.location.hash.replace(/^#\/?/, ''))
  const returnPath = archiveProblemId && currentPage.split('?', 1)[0] === 'practice'
    ? 'practice?' + new URLSearchParams({ p: archiveProblemId })
    : currentPage

  return (
    <a
      href={accountHref(returnPath)}
      className={quiet
        ? 'text-sm text-ink-2 underline underline-offset-2 hover:text-ink'
        : 'inline-flex min-h-11 items-center rounded-[3px] bg-accent px-4 text-sm font-medium text-accent-ink hover:opacity-90'}
    >
      {session ? 'Verify email to save progress' : 'Sign in to save progress'}
    </a>
  )
}
