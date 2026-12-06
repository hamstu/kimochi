/** The local stats API's key (Settings → Stats; src-tauri/src/stats_api.rs): made and checked. */

/** A new key: 24 random bytes, base64url (32 characters). */
export function generateKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24))
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

/** Why a typed key can't be used, or null. */
export function keyProblem(key: string): string | null {
  if (key === '') return null
  if (key.length < 12) return 'Use at least 12 characters, or generate one.'
  if (key.length > 128) return 'Use at most 128 characters.'
  if (!/^[\x21-\x7e]+$/.test(key)) return 'Use letters, digits and symbols, without spaces.'
  return null
}
