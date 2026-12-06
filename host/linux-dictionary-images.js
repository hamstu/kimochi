/* eslint @typescript-eslint/explicit-function-return-type: "off" -- Plain JS host adapter. */
// Preserve the vendor importer and try its normal browser decoder first.
export function linuxImageLoader(original, invoke) {
  return async function (content, mediaType, transfer) {
    try {
      return await original.call(this, content, mediaType, transfer)
    } catch (error) {
      if (mediaType !== 'image/avif') throw error
      const png = await invoke('linux_dictionary_image', new Uint8Array(content))
      const converted =
        png instanceof ArrayBuffer
          ? png
          : ArrayBuffer.isView(png)
            ? png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength)
            : new Uint8Array(png).buffer
      return original.call(this, converted, 'image/png', transfer)
    }
  }
}

export async function installLinuxDictionaryImages(win) {
  if ((await win.chrome.runtime.getPlatformInfo()).os !== 'linux') return
  const { DictionaryImporterMediaLoader } = await import('/js/dictionary/dictionary-importer-media-loader.js')
  const prototype = DictionaryImporterMediaLoader.prototype
  if (prototype.kimochiLinuxImages) return
  prototype.getImageDetails = linuxImageLoader(prototype.getImageDetails, (command, args) => {
    const tauri = frameTauri(win)
    if (!tauri) throw Error('Kimochi is not reachable from this page to convert AVIF images')
    return tauri.core.invoke(command, args)
  })
  prototype.kimochiLinuxImages = true
}

/**
 * The Tauri API a frame can call: its own, else its top window's. Yomitan's settings page is a
 * frame of the dictionary window, and served by Vite (development builds) it has no `__TAURI__`
 * of its own, so a dictionary with AVIF images failed to import there.
 */
export function frameTauri(win) {
  if (win.__TAURI__?.core) return win.__TAURI__
  try {
    return win.top?.__TAURI__?.core ? win.top.__TAURI__ : null
  } catch {
    // A cross-origin top window: nothing to borrow.
    return null
  }
}

export function dictionaryImageType(media) {
  if (media.mediaType !== 'image/avif') return media.mediaType
  const bytes = new Uint8Array(media.content)
  const signature = [137, 80, 78, 71, 13, 10, 26, 10]
  return signature.every((byte, index) => bytes[index] === byte) ? 'image/png' : media.mediaType
}
