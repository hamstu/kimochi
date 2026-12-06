import { useEffect, useRef, type CSSProperties } from 'react'
import { afterLoadAndIdle } from '../../lib/idle'

/**
 * The hero's glow of letters from the world's writing systems (the renderer and its story:
 * glyphGlowRenderer.ts). This component is only the canvas, the same in the prerendered HTML as
 * after hydration, so the space is there from the first paint and nothing shifts. The renderer is
 * a separate chunk, imported once the page has loaded and the browser is idle: the page is fully
 * clickable before any WebGL, font or atlas work starts (#366). The canvas stays transparent until
 * its first frame is on screen, then fades in while the orb blooms from its centre.
 */
export function GlyphGlow({ className = '', style }: { className?: string; style?: CSSProperties }) {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current
    if (!canvas || typeof WebGL2RenderingContext === 'undefined') return
    let stop: (() => void) | null = null
    let cancelled = false
    const cancelWait = afterLoadAndIdle(() => {
      void import('./glyphGlowRenderer')
        .then(({ startGlyphGlow }) => {
          if (cancelled) return
          stop = startGlyphGlow(canvas, () => {
            canvas.dataset.shown = ''
          })
        })
        .catch((err: unknown) => console.warn('GlyphGlow:', err))
    })
    return () => {
      cancelled = true
      cancelWait()
      stop?.()
    }
  }, [])

  return (
    <canvas
      ref={ref}
      aria-hidden
      style={style}
      className={`pointer-events-none block opacity-0 transition-opacity duration-[1400ms] ease-out data-shown:opacity-100 motion-reduce:transition-none ${className}`}
    />
  )
}
