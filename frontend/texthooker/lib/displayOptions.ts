/**
 * Popup display preferences from Yomitan 26.11.25.0+'s `/displayOptions`.
 *
 * Maps the subset of Yomitan's active-profile display options that fit cleanly with Kimochi's own
 * pop-up design (custom reading font, compact glossary layout, compact tags, and pitch accent
 * visibility). Missing options or older Yomitan versions (< 26.11.25.0) resolve to Kimochi's
 * existing defaults.
 */

export interface YomitanDisplayOptions {
  general?: {
    language?: string
    glossaryLayoutMode?: string
    compactTags?: boolean
    showPitchAccentDownstepNotation?: boolean
    showPitchAccentPositionNotation?: boolean
    showPitchAccentGraph?: boolean
    fontFamily?: string
  }
  scanning?: {
    enableSearchTags?: boolean
  }
}

export interface ResolvedDisplayPrefs {
  /** Non-empty custom fontFamily configured in Yomitan, or null to keep Kimochi's font. */
  fontFamily: string | null
  /** True when Yomitan uses a compact glossary layout (`compact` or `compact-popup-gloss`). */
  compactGlossary: boolean
  /** True when Yomitan has `compactTags` enabled. */
  compactTags: boolean
  /** False only when all three pitch accent notations are explicitly disabled in Yomitan. */
  showPitchAccents: boolean
}

export const DEFAULT_DISPLAY_PREFS: ResolvedDisplayPrefs = {
  fontFamily: null,
  compactGlossary: false,
  compactTags: false,
  showPitchAccents: true
}

function sanitizeFontFamily(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const cleaned = raw.replace(/[;{}\r\n]/g, '').trim()
  return cleaned.length > 0 ? cleaned : null
}

export function resolveDisplayPrefs(options: YomitanDisplayOptions | null | undefined): ResolvedDisplayPrefs {
  const general = options?.general
  if (!general || typeof general !== 'object') return DEFAULT_DISPLAY_PREFS

  const pitchHidden =
    general.showPitchAccentDownstepNotation === false &&
    general.showPitchAccentPositionNotation === false &&
    general.showPitchAccentGraph === false

  return {
    fontFamily: sanitizeFontFamily(general.fontFamily),
    compactGlossary: typeof general.glossaryLayoutMode === 'string' && general.glossaryLayoutMode.startsWith('compact'),
    compactTags: general.compactTags === true,
    showPitchAccents: !pitchHidden
  }
}
