/**
 * "Experimental", on an engine that is newer and less proven in Kimochi (an `experimental` entry
 * of `DICTIONARY_ENGINES` in ui/settings.ts). Generic, so any chooser can mark one; pointing at it
 * says what it means.
 */
import type { ReactNode } from 'react'
import { Badge, Tooltip } from '@kit'
import { EXPERIMENTAL_HINT } from '@ui/settings'

export function ExperimentalBadge({ className }: { className?: string }): ReactNode {
  return (
    <Tooltip content={EXPERIMENTAL_HINT}>
      <Badge tone="warn" className={className}>
        Experimental
      </Badge>
    </Tooltip>
  )
}
