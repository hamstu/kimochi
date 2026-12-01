/**
 * The Stats footer's ⋯ menu, beside the session picker: export the range and sessions on screen as
 * a CSV, or the whole reading history as the Log's ⋯ menu does.
 */
import type { JSX } from 'react'
import { Download, Ellipsis, Sheet } from 'lucide-react'
import {
  IconButton,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
  Tooltip
} from '@kit'
import { exportReadingHistory, HISTORY_FORMATS } from '@texthooker/lib/readingHistory'

export function StatsMoreMenu({ onExportStats }: { onExportStats: (() => void) | null }): JSX.Element {
  return (
    <Menu>
      <Tooltip content="More">
        <MenuTrigger asChild>
          <IconButton label="More" size="sm">
            <Ellipsis />
          </IconButton>
        </MenuTrigger>
      </Tooltip>
      <MenuContent align="end" side="top">
        <MenuItem icon={<Sheet />} disabled={!onExportStats} onSelect={() => onExportStats?.()}>
          Export these stats (CSV)…
        </MenuItem>
        <MenuSeparator />
        <MenuSub>
          <MenuSubTrigger icon={<Download />}>Export reading history</MenuSubTrigger>
          <MenuSubContent>
            {HISTORY_FORMATS.map((choice) => (
              <MenuItem key={choice.format} onSelect={() => void exportReadingHistory(choice.format)}>
                {choice.label}…
              </MenuItem>
            ))}
          </MenuSubContent>
        </MenuSub>
      </MenuContent>
    </Menu>
  )
}
