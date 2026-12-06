/**
 * Dictionary metadata, aliases and collapsible definitions from Yomitan 26.11.25.0+'s
 * `/dictionaryInfo` (frontend/texthooker/lib/dictionaryInfo.ts).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'

const outDir = await mkdtemp(path.join(tmpdir(), 'kimochi-dict-info-'))
const outfile = path.join(outDir, 'dictionary-info.mjs')
await build({
  entryPoints: [fileURLToPath(new URL('../frontend/texthooker/lib/dictionaryInfo.ts', import.meta.url))],
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022'
})
const { indexDictionaryInfo, dictionaryAlias, dictionaryTooltip, collapsibleModeFor, applyCollapsibleGlossaries } =
  await import(pathToFileURL(outfile).href)
test.after(() => rm(outDir, { recursive: true, force: true }))

const infoMap = indexDictionaryInfo([
  {
    title: 'Jitendex.org [2026-10-03]',
    revision: '2026.10.03.0',
    author: 'Stephen Kraus',
    description: 'Updated monthly.\nSecond line ignored.',
    options: { alias: 'Jitendex', enabled: true, definitionsCollapsible: 'not-collapsible' }
  },
  {
    title: 'デジタル大辞泉',
    revision: '2024',
    options: { alias: '大辞泉', enabled: true, definitionsCollapsible: 'collapsed' }
  },
  {
    title: '明鏡国語辞典',
    options: { alias: '明鏡国語辞典', enabled: true, definitionsCollapsible: 'force-collapsed' }
  },
  {
    title: '新明解',
    options: { alias: '新明解', enabled: true, definitionsCollapsible: 'expanded' }
  }
])

test('dictionaryAlias resolves active-profile alias and falls back to title', () => {
  assert.equal(dictionaryAlias('Jitendex.org [2026-10-03]', infoMap), 'Jitendex')
  assert.equal(dictionaryAlias('デジタル大辞泉', infoMap), '大辞泉')
  assert.equal(dictionaryAlias('Unknown Dict', infoMap), 'Unknown Dict')
  assert.equal(dictionaryAlias('Jitendex.org [2026-10-03]', null), 'Jitendex.org [2026-10-03]')
})

test('dictionaryTooltip formats full title, revision, author and first description line', () => {
  assert.equal(
    dictionaryTooltip('Jitendex.org [2026-10-03]', infoMap),
    'Jitendex.org [2026-10-03]\nRev. 2026.10.03.0 · by Stephen Kraus\nUpdated monthly.'
  )
  assert.equal(dictionaryTooltip('明鏡国語辞典', infoMap), null)
  assert.equal(dictionaryTooltip('Unknown Dict', infoMap), null)
})

test('collapsibleModeFor maps every Yomitan definitionsCollapsible mode', () => {
  assert.deepEqual(collapsibleModeFor('Jitendex.org [2026-10-03]', infoMap), { collapsible: false, collapsed: false })
  assert.deepEqual(collapsibleModeFor('デジタル大辞泉', infoMap), { collapsible: true, collapsed: true })
  assert.deepEqual(collapsibleModeFor('明鏡国語辞典', infoMap), { collapsible: true, collapsed: true })
  assert.deepEqual(collapsibleModeFor('新明解', infoMap), { collapsible: true, collapsed: false })
  assert.deepEqual(collapsibleModeFor('Unknown', infoMap), { collapsible: false, collapsed: false })
})

test('applyCollapsibleGlossaries collapses configured dictionaries, preserves data-dictionary, and toggles on click', () => {
  const makeButton = () => {
    const listeners = new Map()
    const attrs = new Map()
    const classes = new Set()
    return {
      tagName: 'BUTTON',
      type: '',
      textContent: '',
      set className(v) {
        classes.clear()
        for (const c of v.split(/\s+/).filter(Boolean)) classes.add(c)
      },
      classList: { contains: (c) => classes.has(c) },
      setAttribute: (k, v) => attrs.set(k, v),
      getAttribute: (k) => attrs.get(k) ?? null,
      addEventListener: (ev, fn) => listeners.set(ev, fn),
      removeEventListener: (ev) => listeners.delete(ev),
      click: () => listeners.get('click')?.({ stopPropagation() {} })
    }
  }
  const makeLi = (dict) => ({
    dataset: {},
    children: [],
    firstChild: null,
    getAttribute: (name) => (name === 'data-dictionary' ? dict : null),
    insertBefore(child) {
      this.children.unshift(child)
      this.firstChild = child
    }
  })

  const plainLi = makeLi('Jitendex.org [2026-10-03]')
  const collapsedLi = makeLi('デジタル大辞泉')
  const expandedLi = makeLi('新明解')
  const doc = { createElement: () => makeButton() }
  const container = { ownerDocument: doc, querySelectorAll: () => [plainLi, collapsedLi, expandedLi] }

  const cleanup = applyCollapsibleGlossaries(container, infoMap, doc)

  // Non-collapsible dictionary is left completely untouched.
  assert.equal(plainLi.children.length, 0)
  assert.equal(plainLi.dataset.kimochiCollapsible, undefined)

  // Collapsed dictionary starts collapsed with its alias as toggle label.
  assert.equal(collapsedLi.getAttribute('data-dictionary'), 'デジタル大辞泉')
  assert.equal(collapsedLi.dataset.kimochiCollapsible, '1')
  assert.equal(collapsedLi.dataset.kimochiCollapsed, 'true')
  assert.equal(collapsedLi.children[0].textContent, '大辞泉')
  assert.equal(collapsedLi.children[0].getAttribute('aria-expanded'), 'false')

  // Clicking expands it.
  collapsedLi.children[0].click()
  assert.equal(collapsedLi.dataset.kimochiCollapsed, 'false')
  assert.equal(collapsedLi.children[0].getAttribute('aria-expanded'), 'true')

  // Expanded collapsible dictionary starts open and collapses on click.
  assert.equal(expandedLi.dataset.kimochiCollapsed, 'false')
  assert.equal(expandedLi.children[0].getAttribute('aria-expanded'), 'true')
  expandedLi.children[0].click()
  assert.equal(expandedLi.dataset.kimochiCollapsed, 'true')

  cleanup()
})
