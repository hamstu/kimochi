/**
 * The chosen source's text, as the sidebar shows it (ui/source-text.ts): how a window or screen
 * is read (OCR, Hook, Clipboard or WebSocket over it), whether Clipboard and WebSocket are Text
 * only, and the source's own settings for what OCR does beside reliable text.
 */
import { useEffect, useState } from 'react'
import { getSettings, onSettingsChange } from '@texthooker/lib/settings'
import type { InputSource } from '@texthooker/input-source'
import {
  profileOf,
  sourceCardKey,
  sourceProfileKey,
  textModeOf,
  withProfile,
  type DescribedSource,
  type SourceProfile,
  type SourceProfiles,
  type TextMode
} from '@ui/source-text'
import { getSetting, setSetting } from '../bridge/settings'
import { useHookStatus } from '../bridge/textHook'
import { useHookPlacement } from './hookPlacement'
import { useSetting } from '../bridge/useSetting'

/** The Log's input and whether Clipboard and WebSocket are Text only, followed live. */
export function useReaderInput(): { input: InputSource; textOnly: boolean | undefined } {
  const read = (): { input: InputSource; textOnly: boolean | undefined } => {
    const settings = getSettings()
    return { input: settings.inputSource, textOnly: settings.textOnly }
  }
  const [value, setValue] = useState(read)
  useEffect(
    () =>
      onSettingsChange((next) =>
        setValue((was) =>
          was.input === next.inputSource && was.textOnly === next.textOnly
            ? was
            : { input: next.inputSource, textOnly: next.textOnly }
        )
      ),
    []
  )
  return value
}

/** Changes the profile kept under `key`. */
export async function updateSourceProfile(key: string, change: Partial<SourceProfile>): Promise<void> {
  const profiles = (await getSetting<SourceProfiles>('sourceProfiles', {})) ?? {}
  await setSetting('sourceProfiles', withProfile(profiles, key, change))
}

/** The profile kept for a source not chosen yet (the source grid's), read once. */
export async function storedProfile(source: DescribedSource): Promise<ReturnType<typeof profileOf>> {
  const profiles = (await getSetting<SourceProfiles>('sourceProfiles', {})) ?? {}
  return profileOf(profiles, sourceProfileKey(source))
}

export interface SourceText {
  input: InputSource
  textOnly: boolean | undefined
  /** How the chosen window or screen is read; null without one (or Text only, or Browser). */
  mode: TextMode | null
  /** Hook, or Clipboard or WebSocket over the window: the card shows the line. */
  reliable: boolean
  key: string | null
  profile: ReturnType<typeof profileOf>
  update: (change: Partial<SourceProfile>) => void
}

/** The chosen source's text and its own settings. */
export function useSourceText(source: DescribedSource | null | undefined): SourceText {
  const { input, textOnly } = useReaderInput()
  const [profiles] = useSetting<SourceProfiles>('sourceProfiles', {})
  const key = sourceProfileKey(source)
  const mode = textModeOf(input, textOnly, Boolean(source))
  return {
    input,
    textOnly,
    mode,
    reliable: mode !== null && mode !== 'ocr',
    key,
    profile: profileOf(profiles, key),
    update: (change) => {
      if (key) void updateSourceProfile(key, change).catch(() => {})
    }
  }
}

/**
 * The OCR model only matters while OCR is at work: reading the screen or the browser extension's
 * pictures, or beside reliable text (Hook, or Clipboard or WebSocket over the window) placing its
 * card (Auto align, kept per game) or reading the other text on the screen (ui/source-text.ts).
 */
export function useReadsScreen(source: DescribedSource | null): boolean {
  const text = useSourceText(source)
  const hook = useHookStatus()
  const cardKey =
    text.mode === 'hook' ? (hook.exe ?? null) : text.reliable ? sourceCardKey(text.key ?? 'unknown') : null
  const placement = useHookPlacement(cardKey)
  if (text.input === 'browser' || text.input === 'ocr') return true
  if (!text.reliable) return false
  return Boolean(placement?.on) || text.profile.otherText
}
