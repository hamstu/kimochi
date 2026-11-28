// Settings → Stats: the reading-time rules moved here from Log & Sessions (same settings, same
// controls).
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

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
