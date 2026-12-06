import { Suspense, use, type ComponentType } from 'react'

/**
 * Every route's page, each its own chunk, so a visitor downloads the page they opened and not the
 * whole site (#366): the account pages, the FAQ and the rest stay off the home page, and the home
 * page's demo off theirs. A page renders synchronously once loaded, so prerendering
 * (entry-server.tsx: loadAllPages) and hydration (main.tsx loads the page first) see the same
 * tree; prerendered HTML also preloads the page's chunk and its CSS (scripts/prerender.mjs, from
 * `file`). Only a client-side navigation to a page not loaded yet waits for it.
 */
export interface Page {
  /** The page's source, as Vite's build manifest names it. */
  file: string
  load: () => Promise<void>
  /** The page, inside its own Suspense boundary. */
  Element: () => React.ReactNode
}

function page(file: string, importer: () => Promise<ComponentType>): Page {
  let Component: ComponentType | null = null
  let pending: Promise<void> | null = null
  const load = (): Promise<void> =>
    (pending ??= importer().then((c) => {
      Component = c
    }))
  function Loaded() {
    if (!Component) use(load())
    const C = Component!
    return <C />
  }
  return {
    file,
    load,
    Element: () => (
      <Suspense fallback={null}>
        <Loaded />
      </Suspense>
    )
  }
}

/** Route paths (as in src/lib/seo.js) to their pages. */
export const PAGES: Record<string, Page> = {
  '/': page('src/pages/Home.tsx', () => import('./Home').then((m) => m.Home)),
  '/privacy': page('src/pages/Privacy.tsx', () => import('./Privacy').then((m) => m.Privacy)),
  '/terms': page('src/pages/Terms.tsx', () => import('./Terms').then((m) => m.Terms)),
  '/faq': page('src/pages/Faq.tsx', () => import('./Faq').then((m) => m.Faq)),
  '/compare': page('src/pages/Compare.tsx', () => import('./Compare').then((m) => m.Compare)),
  '/download/linux': page('src/pages/DownloadLinux.tsx', () => import('./DownloadLinux').then((m) => m.DownloadLinux)),
  '/linux-steam-deck-text-hooker': page('src/pages/LinuxTextHooker.tsx', () =>
    import('./LinuxTextHooker').then((m) => m.LinuxTextHooker)
  ),
  '/account': page('src/pages/Account.tsx', () => import('./Account').then((m) => m.Account)),
  '/account/sign-in': page('src/pages/AccountSignIn.tsx', () => import('./AccountSignIn').then((m) => m.AccountSignIn)),
  '/account/sign-up': page('src/pages/AccountSignUp.tsx', () => import('./AccountSignUp').then((m) => m.AccountSignUp)),
  '/account/forgot': page('src/pages/AccountForgot.tsx', () => import('./AccountForgot').then((m) => m.AccountForgot)),
  '/account/reset': page('src/pages/AccountReset.tsx', () => import('./AccountReset').then((m) => m.AccountReset)),
  '/account/verify': page('src/pages/AccountVerify.tsx', () => import('./AccountVerify').then((m) => m.AccountVerify)),
  '/account/admin': page('src/pages/AccountAdmin.tsx', () => import('./AccountAdmin').then((m) => m.AccountAdmin)),
  '/account/admin/downloads': page('src/pages/AccountAdminDownloads.tsx', () =>
    import('./AccountAdminDownloads').then((m) => m.AccountAdminDownloads)
  ),
  '/link': page('src/pages/LinkApp.tsx', () => import('./LinkApp').then((m) => m.LinkApp))
}

export const NOT_FOUND_PAGE = page('src/pages/NotFound.tsx', () => import('./NotFound').then((m) => m.NotFound))

/** The page a URL path shows (the 404 page for an unknown path). */
export function pageFor(pathname: string): Page {
  return PAGES[pathname.replace(/\/+$/, '') || '/'] ?? NOT_FOUND_PAGE
}

/** Loads every page: prerendering renders them all synchronously. */
export async function loadAllPages(): Promise<void> {
  await Promise.all([...Object.values(PAGES), NOT_FOUND_PAGE].map((p) => p.load()))
}
