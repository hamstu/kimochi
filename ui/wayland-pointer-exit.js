/** A layer surface receives no global pointer feed outside its input regions.
 * Release its last text hover on exit, but allow crossing the transparent gap
 * into a dictionary iframe before dismissing the lookup.
 */
export function installWaylandPointerExit(win, { leave, enter = () => {}, dismiss, delay = 400 }) {
  const root = win.document.documentElement
  let timer = null
  let nativeInside = null
  let sampledInside = null
  let popupInside = false
  const cancel = () => {
    if (timer !== null) win.clearTimeout(timer)
    timer = null
  }
  const onPopup = () => sampledInside === null && popupInside
  const scheduleDismiss = () => {
    if (onPopup() || timer !== null) return
    timer = win.setTimeout(() => {
      timer = null
      if (!onPopup()) dismiss()
    }, delay)
  }
  const exit = () => {
    leave()
    scheduleDismiss()
  }
  const domEnter = () => {
    // WebKit can deliver queued/synthetic moves after the native surface exit.
    if (nativeInside === false || sampledInside === false) return
    enter()
    cancel()
  }
  root.addEventListener('mouseleave', exit)
  root.addEventListener('mouseenter', domEnter)
  // A move received in this document also proves the layer has the pointer.
  win.addEventListener('pointermove', domEnter, true)
  const stop = () => {
    cancel()
    root.removeEventListener('mouseleave', exit)
    root.removeEventListener('mouseenter', domEnter)
    win.removeEventListener('pointermove', domEnter, true)
  }
  stop.enter = () => {
    nativeInside = true
    if (sampledInside === false) return
    enter()
    cancel()
  }
  stop.leave = () => {
    nativeInside = false
    if (sampledInside !== null) return
    exit()
  }
  // A separate dictionary layer surface (`reader-popup*`) holds the pointer: keep the card open
  // while the pointer is on it when native surface edges decide (`sampledInside === null`), and
  // start exit grace once it leaves both the overlay and the card.
  stop.popup = (inside) => {
    popupInside = Boolean(inside)
    if (sampledInside !== null) return
    if (popupInside) cancel()
    else if (stop.outside()) scheduleDismiss()
  }
  stop.sample = (inside) => {
    sampledInside = inside
    if (inside) {
      enter()
      cancel()
    } else exit()
  }
  // The poll stopped: the surface's own edges decide again.
  stop.unsample = () => {
    sampledInside = null
  }
  stop.outside = () => sampledInside === false || (sampledInside === null && nativeInside === false)
  win.addEventListener('pagehide', stop, { once: true })
  return stop
}
