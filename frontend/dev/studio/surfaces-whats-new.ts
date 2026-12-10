/**
 * DEV-ONLY: What's new in the UI studio. The main window with the dialog open on one release's tour
 * (site-docs/public/whats-new/<slug>/whats-new.md, ui/whats-new.ts): pick the release above the
 * frame (the one being written is "Next"), the slide to open on, and how the media loads. The
 * pictures come from this checkout (`/__whats-new/`), so a re-rendered file shows on reload.
 */
import { NEXT } from '@ui/whats-new'
import { WHATS_NEW_RELEASES } from '../../bridge/whatsNew'
import type { Surface } from './types'

const releases = WHATS_NEW_RELEASES.map((r) => ({
  value: r.slug,
  label: r.slug === NEXT ? 'Next (unreleased)' : r.slug
}))

const most = Math.max(1, ...WHATS_NEW_RELEASES.map((r) => r.slides.length))

export const WHATS_NEW_SURFACES: Surface[] = [
  {
    id: 'whats-new',
    group: 'Main window',
    label: "What's new",
    page: 'panel.html',
    params: { window: 'log', whatsnew: '1' },
    size: { width: 1040, height: 720, minWidth: 520, minHeight: 420 },
    contexts: {
      param: 'wnrelease',
      label: 'Release',
      options: releases.length ? releases : [{ value: NEXT, label: 'Next' }]
    },
    groups: [
      {
        title: "What's new",
        controls: [
          {
            kind: 'select',
            param: 'wnslide',
            label: 'Open on slide',
            default: '0',
            options: Array.from({ length: most }, (_, i) => ({ value: String(i), label: String(i + 1) }))
          },
          {
            kind: 'select',
            param: 'wnmedia',
            label: 'Media',
            default: 'live',
            help: 'Slow holds every picture 2.5 s (the loading sheen); offline loads none (the placeholders).',
            options: [
              { value: 'live', label: 'Loads normally' },
              { value: 'slow', label: 'Slow network' },
              { value: 'offline', label: 'Offline' }
            ]
          }
        ]
      }
    ]
  }
]
