// What keeps the home page fast to load and clickable from the first moment (#366). These read the
// sources: the work they guard against is a static import or a stylesheet @import away.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { NOT_FOUND, ROUTES } from '../src/lib/seo.js'

const read = (path) => readFile(new URL(`../src/${path}`, import.meta.url), 'utf8')
const staticImports = (src) => [...src.matchAll(/^import[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1])

test('the glyph glow renderer is only ever imported dynamically', async () => {
  for (const file of ['components/home/Hero.tsx', 'components/home/GlyphGlow.tsx', 'pages/Home.tsx']) {
    const src = await read(file)
    assert.ok(
      !staticImports(src).some((s) => s.includes('glyphGlowRenderer')),
      `${file} imports the renderer statically`
    )
  }
  const glow = await read('components/home/GlyphGlow.tsx')
  assert.match(glow, /import\('\.\/glyphGlowRenderer'\)/)
  assert.match(glow, /afterLoadAndIdle\(/, 'the renderer waits for load and an idle moment')
  // The canvas is in the prerendered HTML, transparent until its first frame is on screen.
  assert.match(glow, /opacity-0/)
  assert.match(glow, /data-shown:opacity-100/)
})

test('the glow never reads its atlas back on the main thread', async () => {
  const src = await read('components/home/glyphGlowRenderer.ts')
  // Only the 32 px measuring canvases and the 1 px colour probe are read.
  for (const [, w, h] of src.matchAll(/getImageData\(0, 0, (\w+), (\w+)\)/g)) {
    assert.ok(['32', '1'].includes(w) && w === h, `getImageData(${w}, ${h})`)
  }
  assert.match(src, /KHR_parallel_shader_compile/)
})

test('the render-blocking stylesheet leaves out Noto Sans JP and Caveat', async () => {
  const tokens = await read('styles/tokens.css')
  assert.doesNotMatch(tokens, /@import '@fontsource-variable\/(noto-sans-jp|caveat)/)
  const main = await read('main.tsx')
  assert.match(main, /import\('@fontsource-variable\/noto-sans-jp\/wght\.css'\)/)
  assert.match(main, /import\('@fontsource-variable\/caveat\/wght\.css'\)/)
})

test('every route has its own lazily loaded page, and only those', async () => {
  const src = await read('pages/index.tsx')
  const paths = [...src.matchAll(/^ {2}'(\/[^']*)': page\(/gm)].map((m) => m[1])
  assert.deepEqual(paths.toSorted(), ROUTES.map((r) => r.path).toSorted())
  assert.equal(NOT_FOUND.path, '/404')
  const app = await read('App.tsx')
  assert.ok(!staticImports(app).some((s) => s.startsWith('./pages/')), 'App imports a page statically')
})

test('the live demo loads Kimochi’s Log on Play, not when it scrolls near', async () => {
  const src = await read('demo/LiveDemo.tsx')
  assert.doesNotMatch(src, /if \(near\) \{\s*setLoadLog\(true\)/)
  assert.match(src, /const play = \(\): void => \{\s*setLoadLog\(true\)/)
})
