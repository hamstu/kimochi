import { useEffect } from 'react'
import { Route, Routes, useLocation } from 'react-router'
import { Layout } from './components/Layout'
import { NOT_FOUND_PAGE, PAGES } from './pages'
import { SessionProvider } from './lib/session'
import { canonicalUrl, routeMeta } from './lib/seo.js'

/**
 * Keep the head in step on client-side navigation. Prerendered pages already ship these tags
 * (scripts/prerender.mjs); routes and their titles live in src/lib/seo.js.
 */
function useDocumentHead() {
  const { pathname } = useLocation()
  useEffect(() => {
    const route = routeMeta(pathname)
    document.title = route.title
    setHeadTag('meta[name="description"]', 'meta', { name: 'description', content: route.description })
    setHeadTag('meta[name="robots"]', 'meta', route.index ? null : { name: 'robots', content: 'noindex' })
    setHeadTag(
      'link[rel="canonical"]',
      'link',
      route.index ? { rel: 'canonical', href: canonicalUrl(route.path) } : null
    )
  }, [pathname])
}

/** Create, update or (with null) remove one head element. */
function setHeadTag(selector: string, tag: 'meta' | 'link', attrs: Record<string, string> | null) {
  let el = document.head.querySelector(selector)
  if (!attrs) return el?.remove()
  if (!el) el = document.head.appendChild(document.createElement(tag))
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
}

export function App() {
  useDocumentHead()
  return (
    <SessionProvider>
      <Routes>
        <Route element={<Layout />}>
          {Object.entries(PAGES).map(([path, page]) =>
            path === '/' ? (
              <Route key={path} index element={<page.Element />} />
            ) : (
              <Route key={path} path={path.slice(1)} element={<page.Element />} />
            )
          )}
          <Route path="*" element={<NOT_FOUND_PAGE.Element />} />
        </Route>
      </Routes>
    </SessionProvider>
  )
}
