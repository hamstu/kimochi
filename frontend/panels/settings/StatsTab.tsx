/**
 * Settings → Stats: how reading time is counted (moved here from Log & Sessions; the same
 * settings, read by the Log's footer, the Stats tab and the exports).
 */
import type { ReactNode } from 'react'
import { Select, SettingsPage, SettingsRow, SettingsSection, Switch } from '@kit'
import { updateSettings } from '@texthooker/lib/settings'
import { WithReaderSettings } from './ReaderSettingsProvider'
import { NumberField } from './fields'

/** When a reading day starts (lib/readingTime.ts `readingDay`). */
const DAY_START_OPTIONS = [0, 1, 2, 3, 4, 5, 6].map((hour) => ({
  value: String(hour),
  label: hour === 0 ? 'Midnight' : `${hour} am`
}))

export function StatsTab(): ReactNode {
  return (
    <SettingsPage title="Stats" description="How reading time is counted.">
      <WithReaderSettings>
        {(settings) => (
          <div className="texthooker">
            <SettingsSection
              title="Reading time"
              footnote="Choose which stats the Log's footer shows from the Log's ⋯ menu."
            >
              <SettingsRow
                label="Max time per line"
                controlId="log-afk"
                description="The maximum amount of time Kimochi will count for you reading a single line."
              >
                <NumberField
                  id="log-afk"
                  value={settings.afkThresholdSec}
                  min={10}
                  max={600}
                  step={5}
                  fallback={300}
                  onCommit={(v) => void updateSettings({ afkThresholdSec: v })}
                />
              </SettingsRow>
              <SettingsRow
                label="Ignore skipped lines"
                controlId="log-skip-fast"
                description="Lines that flash by under a second apart don't count."
              >
                <Switch
                  id="log-skip-fast"
                  checked={settings.skipFastLines}
                  onCheckedChange={(v) => void updateSettings({ skipFastLines: v })}
                />
              </SettingsRow>
              <SettingsRow label="Day starts at" description="Reading before this hour counts toward the day before.">
                <Select
                  aria-label="Day starts at"
                  value={String(settings.dayStartHour)}
                  onValueChange={(hour) => void updateSettings({ dayStartHour: Number(hour) })}
                  options={DAY_START_OPTIONS}
                />
              </SettingsRow>
            </SettingsSection>
          </div>
        )}
      </WithReaderSettings>
    </SettingsPage>
  )
}
