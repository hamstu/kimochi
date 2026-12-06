/**
 * The Stats tab's export: the range and sessions on screen as a CSV, a row per reading day and
 * session (what was read that day in that session), for a spreadsheet. The whole reading history,
 * line by line, is the Log's export (`@texthooker/lib/readingHistory`), offered beside it.
 */
import { save } from '@tauri-apps/plugin-dialog'
import { writeTextFile } from '@texthooker/core/files'
import { postActivity } from '../../bridge/activity'
import { defaultSavePath } from '../../bridge/saveLocation'
import type { Bucket } from './statsModel'
import { statsCsv } from './statsCsv'

/** Ask where, then write the range's CSV there. Says how it went in the activity feed. */
export async function exportStats(
  buckets: readonly Bucket[],
  range: { start: string; end: string; names: ReadonlyMap<string, string> }
): Promise<void> {
  const file =
    range.start === range.end ? `kimochi-stats-${range.start}.csv` : `kimochi-stats-${range.start}-to-${range.end}.csv`
  const path = await save({
    title: 'Export stats',
    defaultPath: await defaultSavePath(file),
    filters: [{ name: 'CSV', extensions: ['csv'] }]
  })
  if (!path) return
  try {
    await writeTextFile(path, statsCsv(buckets, range))
    postActivity({ text: 'Exported the stats', tone: 'ok', key: 'stats-export' })
  } catch (error) {
    postActivity({ text: `Could not export the stats: ${String(error)}`, tone: 'error', key: 'stats-export' })
  }
}
