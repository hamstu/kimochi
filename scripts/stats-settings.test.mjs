// Settings → Stats: the reading-time rules moved here from Log & Sessions (same settings, same
// controls), with the local stats API beside them (src-tauri/src/stats_api.rs).
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const read = (file) => readFile(new URL(`../${file}`, import.meta.url), 'utf8')

test('Stats has its own settings page, after Log & Sessions', async () => {
  const nav = await read('frontend/panels/settings/settingsNav.tsx')
  const log = nav.indexOf("{ value: 'log', label: 'Log & Sessions'")
  const stats = nav.indexOf("{ value: 'stats', label: 'Stats'")
  assert.ok(log > 0 && stats > log, 'the Stats page does not follow Log & Sessions')
  for (const file of ['frontend/panels/settings/settingsPages.ts', 'frontend/panels/settings/SettingsPageFor.tsx']) {
    assert.match(await read(file), /\bstats: /, `${file} does not know the Stats page`)
  }
  assert.match(await read('frontend/bridge/tauri.ts'), /\| 'stats'/)
  assert.ok((await read('frontend/dev/studio/surfaces.ts')).includes("['stats', 'Stats']"), 'the studio misses it')
})

test('the reading-time rules moved, whole, from Log & Sessions to Stats', async () => {
  const logTab = await read('frontend/panels/settings/LogTab.tsx')
  const statsTab = await read('frontend/panels/settings/StatsTab.tsx')
  for (const setting of ['afkThresholdSec', 'skipFastLines', 'dayStartHour']) {
    assert.ok(!logTab.includes(setting), `Log & Sessions still sets ${setting}`)
    assert.ok(statsTab.includes(`updateSettings({ ${setting}`), `Stats does not set ${setting}`)
  }
  for (const label of ['Max time per line', 'Ignore skipped lines', 'Day starts at']) {
    assert.ok(statsTab.includes(label), `Stats lost "${label}"`)
  }
})

test('the local API section: off by default, port, network choice with a warning, key, reference', async () => {
  const tab = await read('frontend/panels/settings/StatsTab.tsx')
  assert.match(tab, /useSetting<StatsApiSettings>\('statsApi', SETTINGS_DEFAULTS\.statsApi\)/)
  assert.ok(tab.includes('Let other apps send and read stats'))
  assert.match(tab, /min=\{1024\}\s+max=\{65535\}/, 'the port range is not 1024 to 65535')
  assert.ok(tab.includes('This computer only') && tab.includes('Devices on my network'))
  assert.match(tab, /api\.lan && \(/, 'no warning when the network is chosen')
  assert.ok(tab.includes('Authorization: Bearer <key>'))
  assert.ok(tab.includes("invoke<StatsApiStatus>('stats_api_status')"))
  assert.ok(tab.includes("'stats-api:status'"))
  assert.ok(tab.includes('https://docs.kimochiapp.com/reference/stats-api/'))
})

test('a stats entry for a new game makes its Log session without opening it', async () => {
  const host = await read('frontend/texthooker/host.ts')
  assert.match(host, /sessions: \[[^\]]*'ensureSession'/, 'native cannot ask the Log for ensureSession')
  const sessions = await read('frontend/texthooker/core/sessions.ts')
  const ensure = sessions.slice(sessions.indexOf('export async function ensureSession'))
  const body = ensure.slice(0, ensure.indexOf('\n}\n'))
  assert.ok(!body.includes('switchSession('), 'ensureSession switches sessions')
  assert.ok(body.includes('toLowerCase()'), 'ensureSession does not match names in any case')
})

test('the Stats tab reloads when an entry arrives from outside', async () => {
  const data = await read('frontend/main/stats/statsData.ts')
  assert.ok(data.includes("listen('reading-history:changed'"))
})

const outDir = await mkdtemp(path.join(tmpdir(), 'kimochi-stats-key-'))
const outfile = path.join(outDir, 'statsApiKey.mjs')
await build({
  entryPoints: [fileURLToPath(new URL('../frontend/panels/settings/statsApiKey.ts', import.meta.url))],
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'neutral'
})
const { generateKey, keyProblem } = await import(pathToFileURL(outfile).href)

test('generated keys are long, URL-safe and different each time', () => {
  const a = generateKey()
  const b = generateKey()
  assert.equal(a.length, 32)
  assert.match(a, /^[A-Za-z0-9_-]+$/)
  assert.notEqual(a, b)
  assert.equal(keyProblem(a), null)
})

test('typed keys are checked', () => {
  assert.equal(keyProblem(''), null, 'no key is allowed')
  assert.match(keyProblem('short'), /at least 12/)
  assert.match(keyProblem('has a space in it'), /without spaces/)
  assert.match(keyProblem('ключ-ключ-ключ'), /without spaces/)
  assert.match(keyProblem('x'.repeat(129)), /at most 128/)
  assert.equal(keyProblem('correct-horse-battery'), null)
})
