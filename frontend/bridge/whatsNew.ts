/**
 * Every release's What's new tour (ui/whats-new.ts), its text bundled into the app at build time
 * from site-docs/public/whats-new/<slug>/whats-new.md so the dialog opens offline; the pictures and
 * videos load from the docs site, or in development from this checkout (`/__whats-new/`, served by
 * vite.config.ts).
 */
import { WHATS_NEW_ORIGIN, parseWhatsNew, sortReleases, type WhatsNewRelease } from '@ui/whats-new'

const FILES = import.meta.glob<string>('../../site-docs/public/whats-new/*/whats-new.md', {
  query: '?raw',
  import: 'default',
  eager: true
})

/** Newest first (`next`, then versions high to low). */
export const WHATS_NEW_RELEASES: readonly WhatsNewRelease[] = sortReleases(
  Object.entries(FILES).map(([file, text]) => parseWhatsNew(text, file.split('/').at(-2) ?? ''))
)

/** Where media files load from: this checkout's folder while developing, the docs site when built. */
export const WHATS_NEW_MEDIA_BASE: string = import.meta.env.DEV ? '/__whats-new/' : WHATS_NEW_ORIGIN
