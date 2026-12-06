# Kimochi website

The marketing site for Kimochi: a static Vite 7 + React 19 + TypeScript + Tailwind 4 app with
client-side routes (`react-router`, `BrowserRouter`), prerendered at build time so every marketing
page ships as real HTML with its own head tags (see "Prerendering and SEO"). The marketing pages make one
network call, to the public GitHub API, to find the latest release. The account pages (`/account`,
`/link`) call the Kimochi server's `/api` on the same origin (see "Account pages").

## Run

```sh
npm install --prefix site     # once
npm run site:dev              # http://127.0.0.1:1450 (from the repo root)
npm run site:build            # demo:build (the real Log, into public/demo/) then the prerendered site in site/dist
npm run site:preview          # serve site/dist at http://127.0.0.1:1451 (unknown paths answer 404)
npm --prefix site run check:prerender   # after a build: every route's head tags, JSON-LD and static HTML
npm --prefix site test        # node --test site/test/*.test.mjs
npm --prefix site run typecheck
```

Hosting: serve `site/dist` from the domain root. Every route is a file (`/compare` →
`compare.html`, `/account/sign-in` → `account/sign-in.html`), and unknown paths should get
`404.html` with status 404, not an SPA fallback. `public/_headers` sets an immutable cache on
`/assets/*` and `X-Robots-Tag: noindex` on account pages (Cloudflare Workers Static Assets reads it). Root `oxlint` ignores
`site/**`; the site has its own `tsconfig.json` (strict, `noUnusedLocals`, `checkJs`).

## Layout

```
site/
  index.html              the page template: head:start/head:end (replaced per route), theme-color, pre-paint theme script
  public/                 icons (from `npm run icons`), robots.txt, llms.txt, site.webmanifest, _headers, install.sh
  scripts/                prerender.mjs (writes every route's HTML + sitemap.xml), check-prerender.mjs
  SEO_TODO.md             open questions for the owner (also marked TODO(hamish) in the code)
  src/
    main.tsx              BrowserRouter + App; hydrates prerendered HTML, renders empty shells
    entry-server.tsx      the prerender entry: render(url) with StaticRouter
    App.tsx               routes (from pages/index.tsx); keeps the head in step on client-side navigation
    content/              faq.js (/faq, the home FAQ and its JSON-LD)
    pages/                one component per route: Home, Faq, Privacy, Terms, Compare, DownloadLinux, NotFound,
                          Account*, LinkApp (see "Account pages")
    components/           Layout, Section, Prose, Button, DownloadButton, ThemeToggle,
                          AccountNavLink; account/ (forms, meters, dashboard sections)
    demo/                 the interactive demo (LiveDemo.tsx; see "Demo" below)
    lib/                  seo.js (routes, titles, descriptions, JSON-LD, sitemap), client.ts (hydration-safe
                          browser reads), theme.ts, releases.ts (fetch + detection), assets.js (pure picker),
                          api.ts (account API client), session.tsx (useSession), account.js (pure)
    styles/               tokens.css (colour roles, light/dark), index.css (Tailwind + @theme)
    assets/               images imported by components (import url from '../assets/x.png')
  test/                   node --test files (*.test.mjs)
```

## Conventions

**Pages.** A route is a component in `src/pages/<Name>.tsx`, exported by name
(`export function Privacy()`), registered in `PAGES` in `src/pages/index.tsx` (each page is its own
lazily loaded chunk) and given an entry in `ROUTES` in
`src/lib/seo.js` (title, description, indexed or not, prerendered or a shell). Pages render
inside `Layout` (sticky header, footer); they never render their own header or footer.

**Home sections** use `<Section>` so vertical rhythm stays consistent:

```tsx
<Section id="features" eyebrow="Features" heading="…" lede="…" divider>…</Section>
```

Props: `id?`, `eyebrow?`, `heading?` (h2), `lede?`, `align?: 'start' | 'center'`,
`width?: 'narrow' | 'default' | 'wide'`, `tone?: 'ground' | 'bar'` (bar = quiet slate-2 band with
hairlines), `divider?` (hairline on top), `className?`, `children`. The header nav links to the
ids `features`, `demo` and `download` on `/`, so keep those ids. Only the home hero uses an h1
(`text-display`).

**Long-form pages** (privacy, terms, compare, faq) use `<Prose title lede? page?>` and plain
semantic HTML inside (h2, h3, p, ul, ol, table, blockquote, a, code); `.prose-k` in `index.css`
styles them at ~65ch. Tables scroll horizontally on narrow screens.

**Buttons.** `<Button variant="primary|secondary" size="md|lg" icon={<Icon size={16} aria-hidden />}
href? …>`. With `href`, internal paths (`/compare`, `/#demo`) render a router `Link`; other URLs an
`<a>`; without `href` it is a `<button type="button">`. One primary button per surface (the app's
One Voice rule: indigo means primary action, current, checked or focus, nothing else).
`buttonClass(variant, size, extra)` gives the same classes for custom elements.

**Tokens and Tailwind names.** Never use hex values or `dark:` / `prefers-color-scheme` in
components; use the roles, which already switch with the theme.

| Tailwind | CSS var | Use |
| --- | --- | --- |
| `bg-ground` | `--k-bg` | page ground |
| `bg-bar` | `--k-bar` | header, footer, quiet bands |
| `bg-sunken` | `--k-sunken` | wells: previews, code, empty frames |
| `bg-raised` / `shadow-pop` | `--k-raised` | popovers, floating panels |
| `bg-field` | `--k-field` | secondary buttons, inputs |
| `text-ink` / `text-ink-2` / `text-ink-3` | `--k-text*` | primary / secondary / meta text |
| `border-hairline` / `divide-hairline` | `--k-line` | every divider |
| `border-line-strong` | `--k-line-strong` | control borders |
| `bg-hover` / `bg-press` | `--k-hover` / `--k-press` | neutral hover and selected washes |
| `bg-accent` / `hover:bg-accent-hover` / `text-accent-contrast` | `--k-accent*` | the indigo fill |
| `text-accent-ink` | `--k-accent-text` | indigo as text, icons, links (#3a5bc7 / #9eb1ff) |
| `bg-accent-soft` | `--k-accent-soft` | indigo wash |
| `outline-focus` | `--k-focus` | focus ring (global `:focus-visible` already set) |
| `text-danger` / `text-ok` / `text-warn` | status text | |
| `shadow-frame` | `--k-shadow-frame` | the one big screenshot / demo frame |

Note `text-accent` exists but is the fill colour (#3e63dd), which is too dim on the dark ground:
use `text-accent-ink` for accent text.

Type: `font-sans` (Figtree Variable, the default), `font-jp` (Hiragino Sans, Noto Sans JP
Variable…; also applied automatically to any `lang="ja"` element or `.jp` class), `font-mono`.
Weights are the app's off-grid variable ones: `font-normal` 430, `font-medium` 520,
`font-semibold` 620. Sizes: `text-display` (hero h1, fluid), `text-title` (section h2, fluid),
`text-heading` (h3, 18px), `text-lede` (intro paragraphs), `text-body` (16px), `text-small`
(14px), `text-meta` (12px, medium). Headings get `text-wrap: balance` globally; add `tnum` to any
number (versions, sizes, counts, dates). Radii `rounded-sm|md|lg|xl` are the app's 4/6/8/12px.
Widths: `container-page` utility (max 72rem, 16px gutters on phones, 24px from 640px),
`max-w-prose` (65ch). Mark Japanese text with `lang="ja"`.

**Theme.** `useTheme()` in `src/lib/theme.ts` returns `[choice, setChoice]` with
`'system' | 'light' | 'dark'`, stored in localStorage key `kimochi-site-theme` (try/catch), and
sets `data-theme` on `<html>`. `index.html` applies it before first paint.

**Images** go in `src/assets/` and are imported (Vite fingerprints them). Only files that need a
fixed URL (favicon, robots.txt, a future `og.png`) go in `public/`. Give images explicit `width`
/ `height`, `alt`, and `loading="lazy"` below the fold.

**Downloads.** `<DownloadButton align?="start|center" showAll?={true} className? />` fetches the
newest release from the download mirror, `https://downloads.kimochiapp.com/app/release.json`
(GitHub's release-document shape with the mirror's URLs; CI's `mirror` job writes it once a release
is published and copied), and falls back to
`https://api.github.com/repos/hamstu/kimochi/releases/latest` (unauthenticated) when the mirror
does not answer; either is cached in sessionStorage for 10 minutes. The Linux installer
(`public/install.sh`) reads the same document first and retries a failed mirror download from the
same GitHub release. It detects the OS and CPU (User-Agent Client Hints
`getHighEntropyValues(['architecture', 'bitness'])` in Chromium, else user-agent heuristics;
Safari on a Mac is assumed Apple silicon), and picks an installer with `pickAsset(assets,
platform)` from `src/lib/assets.js`. Asset names are tauri's (`Kimochi_<ver>_aarch64.app.zip`,
`Kimochi_<ver>_x64-setup.exe`, `kimochi_<ver>_amd64.deb`, `kimochi_<ver>_aarch64.AppImage`,
`Kimochi_<ver>_x86_64.flatpak`, …;
an `-arch` suffix before the extension marks the Arch Linux build). Preference: macOS `.dmg` then
`.app.zip`; Windows `-setup.exe` then `.msi`; Linux `.AppImage` then `.deb` then `.flatpak` then `.rpm`, with
every generic build before the `-arch` one. It shows the version, platform and size, plus an
"Other platforms" disclosure. On a rate limit, network error, no published build, a phone, or no build for the platform, it links to
https://github.com/hamstu/kimochi/releases instead. Neither the mirror nor the API ever offers a
draft.

**Linux install guide.** On Linux the button goes to `/download/linux` (`pages/DownloadLinux.tsx`)
instead of a file, because the right install depends on the system; the chevron menu still lists
every file plus a "Linux install guide" item. The page has a segmented chooser (ARIA tabs) for
Steam Deck, Ubuntu/Debian and everything else, each an anchor (`#steam-deck`, `#debian`, `#other`;
aliases like `#ubuntu`, `#fedora` work), then Updating, Uninstalling and "If Kimochi won't start"
(`#wont-start`). The one-line installer command is built from `window.location.origin`
(`curl -fsSL <origin>/install.sh | sh`, script in `public/install.sh`). Pure helpers (hash →
section, installer/apt/AppImage/Flatpak commands, .deb/AppImage/Flatpak picking, the button's href) live in
`src/lib/linux.js` (`test/linux.test.mjs`); `components/CopyCommand.tsx` is the command well with
its Copy button.

## Prerendering and SEO

`npm run build` is three steps: `vite build` (the client, into `dist/`), `vite build --ssr
src/entry-server.tsx` (into `.ssr/`), then `scripts/prerender.mjs`, which renders each route in
`ROUTES` (`src/lib/seo.js`) into a copy of `dist/index.html`: the route's head tags (title,
description, canonical, Open Graph and Twitter with an absolute image, JSON-LD) between
`head:start` and `head:end`, and, for `render: 'full'` pages, the app's HTML in `#root`. It also
writes `404.html` (NotFound) and `sitemap.xml` (indexed routes). `src/main.tsx` hydrates pages that
arrive with content and renders the account shells (`render: 'shell'`, `noindex`) from scratch.
The dev server skips all this and renders in the browser as before.

## Load performance

The home page must paint at once and take clicks from the first moment (#366); `test/load.test.mjs`
guards these:

- **Pages are chunks** (`src/pages/index.tsx`). The prerender loads them all first; each page's
  HTML gets `<link rel="modulepreload">` and its CSS from Vite's build manifest; `main.tsx` loads
  the current page's chunk before hydrating (not with a top-level await: page chunks import from
  the entry) and the other marketing pages once the browser is idle.
- **Nothing heavy before load + idle** (`afterLoadAndIdle`, `usePageIdle` in `src/lib/idle.ts`):
  the hero's glyph glow (`GlyphGlow.tsx` is only the canvas; `glyphGlowRenderer.ts` is imported
  then, compiles its shaders in parallel and builds its atlas in small steps, never reading it back)
  and the Caveat face.
- **The render-blocking CSS is small**: Noto Sans JP's ~120 `@font-face` rules are loaded by
  `main.tsx` after hydration starts, not `@import`ed in `tokens.css`.
- **The demo's Log** (the app's UI, ~1 MB) loads on Play, never on scroll.

Measure with Lighthouse against `vite preview` of a production build (mobile and desktop presets),
before and after a change that touches the home page.

JSON-LD: WebSite and Person (Hamish, Canada) on every indexed page, SoftwareApplication on home,
/compare and /faq, FAQPage on /faq (built from `src/content/faq.js`). `public/llms.txt` is the
plain-text summary for language models; keep it in step with the home page.

**Hydration rule.** The first browser render must match the prerendered HTML. Don't read the
browser (`localStorage`, `matchMedia`, `navigator`, `location`, `document`) in render or in a
`useState` initializer; use `useClientValue(read, serverValue)` or `useMediaQuery(query)` from
`src/lib/client.ts` (or `useDetectedPlatform()` from `releases.ts`), or read it in an effect.
`useGuessedPlatform`, `useResolvedTheme`, `useReducedMotion` (demo) and `useTheme` already follow
this. After a change, `npm run build && npm run preview` and check the console for React error
#418 (hydration mismatch).

## Demo

`<LiveDemo />` (`src/demo/`) plays a synthetic visual novel (`GameScreen`, `SceneArt`: original
CSS/SVG art) with Kimochi's overlay over it: line → scan sweep → word boxes → dictionary popup →
next. Visitors can hover or tap any boxed word. A platform switcher (macOS · Windows · Linux ·
Steam Deck) restyles the stage; Steam Deck replays Gaming Mode's controller flow (both sticks → the
Halo menu → Scan → Read along word to word with the pop-up → A into the pop-up → B back to the
text, B back to the game), ported from the app's `ui/radial-menu.js`, `ui/controller.css` and
`ui/controller-variants.css` with the same class names (`GamingMode.tsx`, `RadialMenu.tsx`), so
the two can be compared rule by rule when the app's design changes.

Beside the game sits the **real Log window**: the app's React UI from the preview harness
(`frontend/dev/`, Tauri runtime mocked), built by `npm run demo:build` (root
`vite.demo.config.ts`) into `site/public/demo/` (gitignored) and embedded as
`/demo/panel.html?window=log&embed=1&sidebar=0&theme=…&platform=…`. The demo posts each line to
it (`postMessage`, handled by `?embed=1` in `frontend/dev/preview-setup.ts`) so it arrives in the
Log as an OCR scan would. The iframe is `inert` and `pointer-events: none` until the visitor
presses "Try it". Without the build (plain `site:dev`) the Log pane says to run `npm run demo:build`.

**The example game** is `frontend/dev/demo-content.ts`, shared with the preview harness: lines
(the ones marked `play` are shown in the game, pre-split into `tokens`), a tiny `vocab`
dictionary, and the scene palette. To swap the game, edit only that file, then rerun
`npm run demo:build`. The site imports it as `@kimochi/demo-content` (alias in `vite.config.ts`,
`paths` in `tsconfig.json`, and `server.fs.allow` so the dev server may serve that one file from
outside `site/`).

The run pauses offscreen and in hidden tabs; with `prefers-reduced-motion` it shows one still
frame with the popup open. The game screen sizes everything in container units (`demo.css`), so it
scales as one picture; at phone width the panes stack and the game stays 16:10.

## Account pages

Optional Kimochi accounts (cloud OCR, read aloud, translation, explanations, backup). The API is
served by the Kimochi server (its source is not public), a Cloudflare Worker that in
production serves **both** this site (`site/dist`, Workers Static Assets with SPA fallback) and
`/api/*` on one origin. So the site calls relative `/api/...` URLs with
`credentials: 'same-origin'`, and the web session is a first-party HttpOnly cookie the pages never
read. State-changing requests carry the browser's `Origin`, which the server checks against its
`PUBLIC_URL`.

| Route | Page | What it does |
| --- | --- | --- |
| `/account` | `Account.tsx` | Dashboard (redirects to sign-in when signed out): profile, plan and monthly usage meters, linked Kimochi apps (sign out each), sign-in methods (password, Google, Discord), backup (storage, sessions, delete all), delete account, sign out. Sections live in `components/account/sections.tsx`. |
| `/account/sign-in` | `AccountSignIn.tsx` | Email + password, Continue with Google/Discord, links to sign-up and forgot. Honours `?returnTo=` (same-origin paths only, via `safeReturnTo`) and shows OAuth `?error=` codes in plain language. |
| `/account/sign-up` | `AccountSignUp.tsx` | Name (optional), email, password (10–200 chars). |
| `/account/forgot` | `AccountForgot.tsx` | Sends a reset link (always reports success, as the API does). |
| `/account/reset?token=` | `AccountReset.tsx` | Choose a new password; signs in and ends other sessions. |
| `/account/verify?token=` | `AccountVerify.tsx` | Confirms the email on load (single-use token, guarded against StrictMode's double effect). |
| `/link?code=` | `LinkApp.tsx` | The app's device-link confirmation: signs in first if needed (returning here), shows the code large with the device name and platform, Approve / Deny, then "Open Kimochi" (`kimochi://account`). Expired or unknown codes, and arriving without a code, show a code entry form. |

- **`src/lib/api.ts`**: the typed client (`api.signIn(…)`, `api.usage()`, …) and types (`User`,
  `Usage`, `Device`, `Backup`, `LinkRequest`). Failures throw `ApiError { status, code, message }`
  from the server's `{ error, message }`; no server at all (network error, or a non-JSON 404/5xx)
  becomes code `network`. OAuth starts are full-page links: `oauthStartUrl(provider, returnTo)`.
- **`src/lib/session.tsx`**: `<SessionProvider>` (wraps the routes in `App.tsx`) loads
  `GET /api/auth/me` once; `useSession()` gives `{ status: 'loading' | 'signed-in' | 'signed-out',
  user, unreachable, refresh, setUser }`. The header's `AccountNavLink` reads it ("Account" /
  "Sign in").
- **`src/lib/account.js`**: pure, tested helpers (`test/account.test.mjs`): `safeReturnTo`,
  `normalizeLinkCode` (`abcd efgh` → `ABCD-EFGH`), `formatCodeInput`, `messageForCode` (API and
  OAuth error codes → sentences), `formatStorage`, `usageFraction`, `resetDay`/`formatResetDay`,
  `relativeTime`, `platformLabel`, `planLabel`, `deleteConfirmMatches`. Plan limits are never
  hard-coded: meters use what `GET /api/v1/usage` and `GET /api/account/backup` return.
- **UI pieces** in `components/account/`: `AuthShell` (narrow page that focuses its h1 after
  navigation), `Field` (label, hint, inline error, `aria-describedby`), `Notice` (tinted callout),
  `SubmitButton` (disabled + `aria-busy` + spinner), `Meter`, `OAuthButtons`, and `parts.tsx`
  (`AccountSection`, `Badge`, `ConfirmButton`). The one primary button per surface is the form's
  submit on auth pages and Approve on `/link`; the dashboard uses secondary buttons only, with
  danger text for destructive ones.

**Run against a local server** (maintainers, who have the server's source). Start the server's
`wrangler dev` on `http://127.0.0.1:3000` with `PUBLIC_URL=http://127.0.0.1:1450`. Then
`npm run site:dev`: Vite proxies `/api` to port 3000 (`server.proxy` in `vite.config.ts`, also
for `site:preview`) **without** `changeOrigin`, so `Host` and `Origin` stay `127.0.0.1:1450`, the
Origin check passes, and cookies and OAuth redirects stay on the site's origin. Emails are not
sent in development; read the links from `GET /api/dev/outbox`. Without the server the account
pages say they cannot reach it, and the marketing pages work as before.

## Keep in mind

- Add shared pieces as new files in `src/components/` rather than growing `Layout.tsx`,
  `src/styles/*` or `src/lib/*`.
- Home page: keep the ids `features`, `demo` and `download` (the header links to them), keep
  `<LiveDemo />` inside `#demo` and a `<DownloadButton />` inside `#download`.
- The demo fills its container's width (16:10 on desktop; it may grow taller on phones) and must
  not cause horizontal scroll at 360px.
- Every indexed route in `ROUTES` has `published` and `updated` dates (JSON-LD `datePublished` /
  `dateModified`, sitemap `lastmod`; long-form pages show them via `<Prose page="/route">`). Bump
  `updated` whenever a page's copy changes.
- Write for people and for AI crawlers alike: key facts (prices, platforms, what it is) as plain
  text in the prerendered HTML, never only behind a toggle, an image or a fetch; clear definitions
  over slogans; dated facts say "as of <month year>".
- Verify with `npm --prefix site run typecheck && npm --prefix site test && npm --prefix site run build`.
