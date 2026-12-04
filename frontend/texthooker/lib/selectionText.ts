/**
 * The selected text as the line reads, without its furigana (Reading: Furigana, LineRow.tsx).
 * A selection's `toString()` includes each `<rt>`, so a copy of 今日 would be 今日きょう. While
 * the text is read the furigana are taken out of layout (`data-reading-text` in log.css): the
 * selection's text is what is laid out, with its line breaks between rows kept.
 */

const RUBY = '.log-lines rt'

/** Whether `selection` takes in any furigana. */
function hasFurigana(selection: Selection): boolean {
  for (const rt of document.querySelectorAll(RUBY)) if (selection.containsNode(rt, true)) return true
  return false
}

/** The selection's text without furigana; '' when nothing is selected. */
export function selectionText(selection: Selection | null = window.getSelection()): string {
  if (!selection || selection.isCollapsed) return ''
  if (!hasFurigana(selection)) return selection.toString()
  const root = document.documentElement
  root.setAttribute('data-reading-text', '')
  try {
    return selection.toString()
  } finally {
    root.removeAttribute('data-reading-text')
  }
}

/** Copies (Cmd+C, Edit → Copy) leave furigana out as well. Returns the uninstaller. */
export function copyWithoutFurigana(): () => void {
  const onCopy = (event: ClipboardEvent): void => {
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || !event.clipboardData || !hasFurigana(selection)) return
    event.clipboardData.setData('text/plain', selectionText(selection))
    event.preventDefault()
  }
  document.addEventListener('copy', onCopy)
  return () => document.removeEventListener('copy', onCopy)
}
