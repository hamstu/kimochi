import { StrictMode } from 'react'
import { createRoot, hydrateRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import { App } from './App'
import { afterLoadAndIdle } from './lib/idle'
import { PAGES, pageFor } from './pages'
import './styles/index.css'

const root = document.getElementById('root')!
const app = (
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>
)

// Marketing pages arrive prerendered (scripts/prerender.mjs) and are hydrated; account pages, and
// every page in the dev server, arrive as an empty shell and render here. The page's own chunk
// first (its HTML already asked for it with modulepreload), so hydration matches the HTML. Not a
// top-level await: the page's chunk imports shared code from this one, which must finish first.
void pageFor(location.pathname)
  .load()
  .catch(() => undefined)
  .then(() => {
    if (root.hasChildNodes()) hydrateRoot(root, app)
    else createRoot(root).render(app)
  })

// The other marketing pages, once the page is idle, so following a link shows the next page at
// once (they are small; the account pages load when visited).
afterLoadAndIdle(() => {
  for (const path of ['/', '/faq', '/compare', '/download/linux', '/privacy', '/terms']) void PAGES[path].load()
})

// Fonts the first paint does not need, kept out of the render-blocking stylesheet (#366). Japanese
// text shows in the system's Japanese font until Noto Sans JP's faces arrive (macOS keeps
// Hiragino: it comes first in --k-font-jp); the handwriting face is for one heading far down.
void import('@fontsource-variable/noto-sans-jp/wght.css')
afterLoadAndIdle(() => void import('@fontsource-variable/caveat/wght.css'))

// Dev only: the in-place copy editor (src/dev/CopyEditor.tsx). Never part of a production build.
if (import.meta.env.DEV) void import('./dev/CopyEditor').then((m) => m.mountCopyEditor())
if (import.meta.env.DEV) void import('./dev/ArtSwitcher').then((m) => m.mountArtSwitcher())
