/* eslint @typescript-eslint/explicit-function-return-type: "off" */

/** A whole screen: shared through the portal, or listed by native capture. */
const isWaylandScreenSourceId = (id) => /^(portal|wayland):display:/.test(id ?? '')
/** Called only by the Linux Wayland branch. Portal consent replaces pointer/display discovery. */
export async function runWaylandQuickShot({ available, catalog, pick, restore, edit, scan, status, log }) {
  if (!available) {
    status('Quick Shot needs native overlay support on this Wayland desktop.')
    log({ check: 'quick-shot-skipped', reason: 'native Wayland overlay unavailable' })
    return
  }
  // Native capture lists every screen; with the portal, a screen shared earlier this session.
  let source = (await catalog()).find((item) => isWaylandScreenSourceId(item.id))
  // The portal has one session: sharing a screen for Quick Shot borrows the reader's, which is
  // given back (from its restore token, no dialog) once Quick Shot is done, however it ends.
  let borrowed = false
  try {
    if (!source) {
      status('Choose an entire screen in the system picker for Quick Shot.')
      borrowed = true
      const result = await pick()
      if (!result?.picked) {
        status(result?.message ?? 'Quick Shot cancelled: no screen shared.')
        log({ check: 'quick-shot-cancelled', reason: result?.reason ?? 'cancelled' })
        return
      }
      source = result.source
    }
    if (!isWaylandScreenSourceId(source?.id)) {
      status('Quick Shot needs an entire screen. Try again and choose a screen in the system picker.')
      log({ check: 'quick-shot-skipped', reason: 'portal window selected instead of screen' })
      return
    }
    const crop = await edit(source.id)
    if (!crop) {
      status('Quick Shot cancelled.')
      log({ check: 'quick-shot-cancelled' })
      return
    }
    await scan(source.id, crop)
  } finally {
    if (borrowed && restore)
      await restore().catch((error) => log({ check: 'quick-shot-restore-failed', error: String(error) }))
  }
}
