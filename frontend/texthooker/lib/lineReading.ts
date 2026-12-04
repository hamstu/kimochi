/**
 * A Log line's reading (ui/line-reading.ts), furigana or a line under it: the dictionary's own parse of the
 * line, asked once per text and kept for the session. Yomitan's scanning parser gives the
 * readings: the built-in Yomitan's `parseText` through the overlay's backend, or the Yomitan
 * API's `/tokenize`. Other engines split words without readings, so a line there has none.
 *
 * Rows ask only once they are on screen (`useOnScreen`), and at most `CONCURRENT` at a time, so
 * a long Log does not queue thousands of parses at the dictionary.
 */
import { invoke } from '@tauri-apps/api/core'
import { useEffect, useMemo, useState, type RefObject } from 'react'
import { toRomaji } from 'wanakana'
import {
  furiganaRuns,
  readingLine,
  readingWords,
  scanningContent,
  type FuriganaRun,
  type ReadingMode,
  type ReadingWord
} from '@ui/line-reading'
import { getSettings } from './settings'

const SCAN_LENGTH = 16
const CONCURRENT = 2

/** null: the dictionary gave no readings for the text. */
const known = new Map<string, ReadingWord[] | null>()
const asking = new Map<string, Promise<ReadingWord[] | null>>()
const queue: (() => void)[] = []
let running = 0

type Host = { toBackend: (message: object) => Promise<{ result?: unknown; error?: unknown } | null> }

async function parse(text: string): Promise<unknown> {
  const settings = getSettings()
  if (settings.dictionaryMode === 'custom-api') {
    return invoke('yomitan_tokenize', {
      baseUrl: settings.yomitanApiUrl,
      body: { text, scan_length: SCAN_LENGTH }
    })
  }
  const host = (window as unknown as { __extensionHost?: Host }).__extensionHost
  if (!host) return null
  const reply = await host.toBackend({
    action: 'parseText',
    params: {
      text,
      optionsContext: { current: true },
      scanLength: SCAN_LENGTH,
      useInternalParser: true,
      useMecabParser: false
    }
  })
  return reply?.error ? null : reply?.result
}

function slot<T>(work: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = (): void => {
      running++
      work()
        .then(resolve, reject)
        .finally(() => {
          running--
          queue.shift()?.()
        })
    }
    if (running < CONCURRENT) run()
    else queue.push(run)
  })
}

function wordsOf(text: string): Promise<ReadingWord[] | null> {
  if (known.has(text)) return Promise.resolve(known.get(text) ?? null)
  let pending = asking.get(text)
  if (!pending) {
    pending = slot(() => parse(text))
      .then((results) => {
        const content = scanningContent(results)
        return content ? readingWords(content) : null
      })
      .catch(() => null)
      .then((words) => {
        // Only a real answer is kept: a dictionary still starting is asked again next time.
        if (words) known.set(text, words)
        asking.delete(text)
        return words
      })
    asking.set(text, pending)
  }
  return pending
}

/** The line's words with their readings, once asked (`enabled`) and answered; null until then. */
function useWords(text: string, enabled: boolean): ReadingWord[] | null {
  const [found, setFound] = useState<{ text: string; words: ReadingWord[] | null } | null>(null)
  useEffect(() => {
    if (!enabled) return
    let live = true
    void wordsOf(text).then((words) => {
      if (live) setFound({ text, words })
    })
    return () => {
      live = false
    }
  }, [text, enabled])
  // Words asked for an earlier text (the line was edited) are not this text's.
  return found?.text === text ? found.words : (known.get(text) ?? null)
}

/** The reading line for `text`, or null (off, furigana, not on screen yet, or no readings). */
export function useLineReading(text: string, mode: ReadingMode, onScreen: boolean): string | null {
  const line = mode === 'hiragana' || mode === 'romaji'
  const words = useWords(text, line && onScreen)
  if (!line || !words) return null
  const reading = readingLine(words, mode, toRomaji)
  // Nothing to add: a line all in kana reads as it is written.
  return mode === 'hiragana' && reading === text ? null : reading || null
}

/** The furigana runs for `text` (Reading: Furigana), or null (not on screen yet, or no readings). */
export function useFurigana(text: string, enabled: boolean): FuriganaRun[] | null {
  const words = useWords(text, enabled)
  return useMemo(() => (enabled && words ? furiganaRuns(words, text) : null), [enabled, words, text])
}

let observer: IntersectionObserver | null = null
const watchers = new WeakMap<Element, (visible: boolean) => void>()

/** True once the element has come near the screen (and from then on). */
export function useOnScreen(ref: RefObject<Element | null>, enabled: boolean): boolean {
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const element = ref.current
    if (!enabled || seen || !element) return
    observer ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) if (entry.isIntersecting) watchers.get(entry.target)?.(true)
      },
      { rootMargin: '400px 0px' }
    )
    watchers.set(element, () => {
      setSeen(true)
      observer?.unobserve(element)
    })
    observer.observe(element)
    return () => {
      observer?.unobserve(element)
      watchers.delete(element)
    }
  }, [ref, enabled, seen])
  return seen
}
