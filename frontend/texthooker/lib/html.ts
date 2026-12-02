import DOMPurify from 'dompurify'
import { marked } from 'marked'

const HTML_CACHE_MAX = 512
const HTML_CACHE_MAX_CHARS = 2 * 1024 * 1024
const htmlCache = new Map<string, string>()
let htmlCacheChars = 0

const CSS_CACHE_MAX = 64
const cssCache = new Map<string, string>()

/** Dictionary/LLM HTML is display data, never executable app code. */
export const displayHtml = (html: string): string => {
  if (!html) return ''
  const hit = htmlCache.get(html)
  if (hit !== undefined) {
    htmlCache.delete(html)
    htmlCache.set(html, hit)
    return hit
  }
  const clean = DOMPurify.sanitize(html)
  const cost = html.length + clean.length
  if (cost <= HTML_CACHE_MAX_CHARS / 4) {
    htmlCache.set(html, clean)
    htmlCacheChars += cost
    while (htmlCache.size > HTML_CACHE_MAX || htmlCacheChars > HTML_CACHE_MAX_CHARS) {
      const oldest = htmlCache.entries().next().value
      if (!oldest) break
      htmlCache.delete(oldest[0])
      htmlCacheChars -= oldest[0].length + oldest[1].length
    }
  }
  return clean
}

/**
 * Stylesheet text (a dictionary's `styles.css`) as display HTML: one `<style>` element, sanitized
 * like the glossaries it styles. FORCE_BODY keeps a leading `<style>` that parsing would otherwise
 * move out of the fragment.
 */
export const displayCss = (css: string): string => {
  if (!css) return ''
  const hit = cssCache.get(css)
  if (hit !== undefined) {
    cssCache.delete(css)
    cssCache.set(css, hit)
    return hit
  }
  const clean = DOMPurify.sanitize(`<style>${css}</style>`, { FORCE_BODY: true })
  cssCache.set(css, clean)
  if (cssCache.size > CSS_CACHE_MAX) {
    const oldest = cssCache.keys().next().value
    if (oldest !== undefined) cssCache.delete(oldest)
  }
  return clean
}

/** A note's Markdown as display HTML: single line breaks kept, as the person typed them. */
export const markdownHtml = (text: string): string =>
  displayHtml(marked.parse(text, { breaks: true, async: false }) as string)
