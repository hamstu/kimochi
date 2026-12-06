/**
 * Display preference mapping from Yomitan 26.11.25.0+'s `/displayOptions`
 * (frontend/texthooker/lib/displayOptions.ts).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'

const outDir = await mkdtemp(path.join(tmpdir(), 'kimochi-display-opts-'))
const outfile = path.join(outDir, 'display-options.mjs')
await build({
  entryPoints: [fileURLToPath(new URL('../frontend/texthooker/lib/displayOptions.ts', import.meta.url))],
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022'
})
const { DEFAULT_DISPLAY_PREFS, resolveDisplayPrefs } = await import(pathToFileURL(outfile).href)
test.after(() => rm(outDir, { recursive: true, force: true }))

test('missing or null options fall back to Kimochi defaults', () => {
  assert.deepEqual(resolveDisplayPrefs(null), DEFAULT_DISPLAY_PREFS)
  assert.deepEqual(resolveDisplayPrefs(undefined), DEFAULT_DISPLAY_PREFS)
  assert.deepEqual(resolveDisplayPrefs({}), DEFAULT_DISPLAY_PREFS)
})

test('maps fontFamily, compact glossary modes, compactTags and pitch accent visibility', () => {
  assert.deepEqual(
    resolveDisplayPrefs({
      general: {
        fontFamily: 'Hiragino Mincho ProN, serif',
        glossaryLayoutMode: 'compact',
        compactTags: true,
        showPitchAccentDownstepNotation: false,
        showPitchAccentPositionNotation: false,
        showPitchAccentGraph: false
      }
    }),
    {
      fontFamily: 'Hiragino Mincho ProN, serif',
      compactGlossary: true,
      compactTags: true,
      showPitchAccents: false
    }
  )

  // compact-popup-gloss also enables compact layout; any single pitch option keeps pitch accents visible.
  assert.deepEqual(
    resolveDisplayPrefs({
      general: {
        fontFamily: '   ',
        glossaryLayoutMode: 'compact-popup-gloss',
        compactTags: false,
        showPitchAccentDownstepNotation: false,
        showPitchAccentPositionNotation: true,
        showPitchAccentGraph: false
      }
    }),
    {
      fontFamily: null,
      compactGlossary: true,
      compactTags: false,
      showPitchAccents: true
    }
  )
})

test('sanitizes CSS injection characters out of fontFamily', () => {
  const prefs = resolveDisplayPrefs({
    general: { fontFamily: 'Noto Sans JP; background: red}' }
  })
  assert.equal(prefs.fontFamily, 'Noto Sans JP background: red')
})
