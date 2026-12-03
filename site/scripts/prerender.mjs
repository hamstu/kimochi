// Prerender: after `vite build` (the client, into dist/) and `vite build --ssr` (src/entry-server.tsx,
// into .ssr/), write every route as static HTML with its own head tags (src/lib/seo.js), plus
// dist/404.html and dist/sitemap.xml. Marketing pages carry their full content and are hydrated by
// src/main.tsx; account pages are head-only shells that render in the browser.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const site = fileURLToPath(new URL('..', import.meta.url))
const dist = join(site, 'dist')
const ssrDir = join(site, '.ssr')

const { render, ROUTES, NOT_FOUND, headTags, outputFile, sitemapXml, loadAllPages, pageFor } = await import(
  pathToFileURL(join(ssrDir, 'entry-server.js')).href
)
// Each page is its own chunk (src/pages/index.tsx): load them all so render() is synchronous.
await loadAllPages()

// Vite's manifest of the client build: a page's chunk, the chunks it imports and their CSS, for
// <link> tags, so the browser fetches them with the entry and the page's CSS applies at first paint.
const manifestFile = join(dist, '.vite', 'manifest.json')
const manifest = JSON.parse(await readFile(manifestFile, 'utf8'))
/** @param {string} path */
function pageLinks(path, lowPriority) {
  const scripts = new Set()
  const styles = new Set()
  const visit = (key) => {
    const chunk = manifest[key]
    if (!chunk || chunk.isEntry || scripts.has(chunk.file)) return
    scripts.add(chunk.file)
    for (const css of chunk.css ?? []) styles.add(css)
    for (const dep of chunk.imports ?? []) visit(dep)
  }
  // A page another page also imports is keyed by its chunk ("_AccountSignIn-….js"), not its source.
  const page = pageFor(path).file
  const name = page.replace(/^.*\//, '').replace(/\.tsx$/, '')
  const key = manifest[page]
    ? page
    : Object.keys(manifest).find((k) => manifest[k].isDynamicEntry && manifest[k].name === name)
  if (!key) throw new Error(`the build manifest has no ${page}`)
  visit(key)
  return [
    ...[...styles].map((f) => `<link rel="stylesheet" crossorigin href="/${f}">`),
    ...[...scripts].map((f) => `<link rel="modulepreload"${lowPriority} crossorigin href="/${f}">`)
  ].join('')
}

const template = await readFile(join(dist, 'index.html'), 'utf8')
const HEAD = /<!-- head:start[\s\S]*?<!-- head:end -->/
const ROOT = '<div id="root"></div>'
if (!HEAD.test(template) || !template.includes(ROOT)) {
  throw new Error('dist/index.html is missing the head:start/head:end block or the empty #root')
}

for (const route of [...ROUTES, NOT_FOUND]) {
  const body = route.render === 'full' ? render(route.path) : ''
  // A prerendered page is readable (and its links work) before any script runs: its scripts yield
  // the network to the HTML, CSS, fonts and images of the first paint. A shell needs them to show
  // anything, so they keep the browser's default priority.
  const low = body ? ' fetchpriority="low"' : ''
  const html = template
    .replace(HEAD, () => headTags(route))
    .replace('<script type="module" crossorigin', () => `<script type="module"${low} crossorigin`)
    .replace('</head>', () => `${pageLinks(route.path, low)}</head>`)
    .replace(ROOT, () => `<div id="root">${body}</div>`)
  const file = join(dist, outputFile(route))
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, html)
  console.log(`prerendered ${route.path.padEnd(18)} → dist/${outputFile(route)}${body ? '' : ' (shell)'}`)
}

await writeFile(join(dist, 'sitemap.xml'), sitemapXml())
console.log('wrote dist/sitemap.xml')
await rm(ssrDir, { recursive: true, force: true })
await rm(join(dist, '.vite'), { recursive: true, force: true })
