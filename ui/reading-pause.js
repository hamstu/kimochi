/**
 * Whose pause it is. Pause & scan and Pause & read along pause the game for one reading, so
 * leaving that reading (Back, Escape, the menu button) resumes the game in the same press. A pause
 * the reader made on its own (Pause game) is theirs: reading on it and leaving keeps it, and so
 * does a pause whose scan found nothing to read, which Back then resumes as any other.
 */
export function createReadingPause() {
  /** Pause & scan / Pause & read along began this pause, and its reading has not opened yet. */
  let asked = false
  /** The pause belongs to the reading that is open. */
  let owned = false
  return {
    /** Pause & scan / Pause & read along was asked for; `alreadyPaused` when the reader had paused before it. */
    asked(alreadyPaused) {
      asked = !alreadyPaused
    },
    /** What was asked for has run: `reading` when controller mode is open on it. */
    ran(reading) {
      if (asked && reading) owned = true
      asked = false
    },
    /** The reader left controller mode: whether the pause goes with it. */
    left() {
      const was = owned
      owned = false
      return was
    },
    /** The pause ended, however it did. */
    ended() {
      asked = false
      owned = false
    }
  }
}
