/**
 * The renderer behind GlyphGlow (GlyphGlow.tsx), loaded on its own after the page has loaded and
 * gone idle, so none of this is on the path to first paint, hydration or the first click.
 *
 * A soft orb of letters glowing out from the top centre of the hero, like ASCII art drawn with
 * the world's writing systems (kana and kanji, Hangul, hanzi, Cyrillic, Greek, Thai, Devanagari and
 * accented Latin), in one WebGL2 fragment pass.
 *
 * The page is a fixed grid of glyph cells. Each cell's intensity is a squashed radial falloff from
 * the orb's centre, times slow, domain-warped fbm noise that drifts and morphs, so patches of the
 * glow brighten and dim like breathing. Intensity sets a cell's opacity, and (through the glyph it
 * picks) its density: the atlas is sorted from the sparsest stroke (ヽ, ı) to the densest (響, 靄),
 * so the core is drawn in heavy kanji and hanzi and the rim in light kana and letters; the scripts
 * mix wherever their densities meet. Glyphs change rarely, each cell on
 * its own clock, cross-fading into the next instead of snapping. Nothing is simulated on the CPU:
 * a frame is a pure function of time, so it costs one draw call.
 *
 * It fades in over ~1.8 s, the orb blooming outward from its centre. Pauses off screen and in
 * hidden tabs, draws one still frame under reduced motion, re-reads its colours (tokens) when the
 * theme changes, and renders nothing where WebGL2 is unavailable.
 *
 * Start-up never holds the main thread for long (#366: the old build read the whole atlas back
 * twice, one copy blurred glyph by glyph, a 2 s task on a fast Mac and ~9 s on a phone): the shaders
 * compile in parallel where the GPU allows (KHR_parallel_shader_compile), and the atlas is built in
 * small steps with a yield between them. The atlas stays on the GPU: two canvases uploaded as
 * textures (the sharp glyphs, and one blurred copy of them), never read back.
 */

// From sparse to dense; the atlas re-sorts them by measured ink, so this order is only a guide.
const GLYPHS = Array.from(
  // Japanese: kana and kanji
  'ヽ丶一ノ・ーニ二ヘへくしつソンシハ人入八十小リりいこ' +
    'アイウカキクケコサスタツテトナホマミムモヤヨラルレロワヲ' +
    'あうおかきさすたちてとなにのはふまみむもやよるれわをん' +
    '日月山川木水火土心気本文言音光空星雨花風雪海夜夢字読語声葉持' +
    '雲霧響輝露願靄漂癒瀬曙霞燈鶴龍' +
    // Korean
    '가나다라마바사아자하한글말빛꿈별달물봄길눈' +
    // Chinese (simplified forms)
    '书学读说话爱梦龙风门马鸟东乐' +
    // Cyrillic
    'ЖДФЯЩЮЛБИЦжлдяю' +
    // Greek
    'αβγδλπσωΩΣΨΦΞ' +
    // Latin with diacritics
    'éèñüçøåßłőžşãâ' +
    // Thai
    'กขคงจนบมรสอ' +
    // Devanagari
    'कखगघचजतनमरस'
)

const ATLAS_COLS = 12
const CELL = 96 // atlas cell, device pixels
// The visitor's own fonts for every script (Japanese first), so the glow costs no downloads. Noto
// Sans JP, the site's web font, comes last: it is fetched only where the system has no Japanese
// font at all (hasLocalKanji), as on a bare Linux install.
const FONT =
  '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic UI", "Yu Gothic", Meiryo, "Noto Sans CJK JP", ' +
  '"Noto Sans JP", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", "Noto Sans CJK KR", ' +
  '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", "Noto Sans CJK SC", "Kohinoor Devanagari", "Nirmala UI", ' +
  '"Noto Sans Devanagari", "Sukhumvit Set", Thonburi, "Leelawadee UI", "Noto Sans Thai", "Segoe UI", ' +
  '"Noto Sans", "Noto Sans JP Variable", sans-serif'
const FADE_MS = 1800

const VERT = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`

const FRAG = `#version 300 es
precision highp float;
uniform vec2 uRes;      // canvas size, device pixels
uniform float uTime;    // seconds
uniform float uScale;   // device pixels per CSS pixel
uniform float uCell;    // grid cell, CSS pixels
uniform float uFade;    // 0..1, the mount fade-in
uniform float uGain;    // peak opacity
uniform float uCeil;    // the most any glyph shows: it stays in the background
uniform vec2 uOrb;      // orb centre, CSS pixels from the top left
uniform vec2 uRadius;   // orb radii, CSS pixels
uniform sampler2D uSharp; // the glyphs, ink in alpha
uniform sampler2D uSoft;  // the same, blurred
uniform vec3 uEdge;     // rim colour
uniform vec3 uInk;      // body colour
uniform vec3 uCore;     // core colour
out vec4 outColor;

const float COLS = ${ATLAS_COLS}.0;
const float COUNT = ${GLYPHS.length}.0;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}

float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 3; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; }
  return s / 0.875;
}

vec2 glyph(float id, vec2 uv) {
  float gx = mod(id, COLS);
  float gy = floor(id / COLS);
  vec2 st = (vec2(gx, gy) + uv) / vec2(COLS, ceil(COUNT / COLS));
  return vec2(texture(uSharp, st).a, texture(uSoft, st).a);
}

void main() {
  vec2 css = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) / uScale;
  vec2 cell = floor(css / uCell);
  vec2 uv = fract(css / uCell);
  vec2 cc = (cell + 0.5) * uCell;

  // The orb: a squashed falloff with a long, faint tail.
  vec2 d = (cc - uOrb) / uRadius;
  float r = length(d);
  float fall = exp(-r * r * 1.4) * 0.85 + exp(-r * 2.2) * 0.25;

  // Slow morphing noise: fbm warped by fbm, drifting.
  float t = uTime;
  vec2 p = cc / 260.0;
  vec2 w = vec2(fbm(p + vec2(0.0, t * 0.08)), fbm(p + vec2(5.2, 1.3) - t * 0.065));
  float n = fbm(p * 1.2 + w * 1.9 + vec2(t * 0.04, -t * 0.05));
  n = smoothstep(0.15, 0.85, n);
  float I = fall * mix(0.4, 1.3, n);

  // Each cell breathes a little on its own.
  float h = hash(cell);
  I *= 0.75 + 0.25 * sin(t * mix(0.6, 1.5, hash(cell + 7.7)) + h * 6.2832);

  // Sparse at the rim: a cell shows only once the glow passes its own threshold (smoothly).
  float h2 = hash(cell + 3.3);
  float present = smoothstep(h2 - 0.1, h2 + 0.1, I * 1.6);

  // Glyph choice: denser glyphs nearer the core, re-rolled rarely, cross-faded on the cell's clock.
  float period = mix(2.0, 6.0, hash(cell + 1.9));
  float ph = t / period + h * 11.0;
  float k = floor(ph);
  float blend = smoothstep(0.6, 1.0, fract(ph));
  float base = clamp(fall, 0.0, 1.0) * 0.82;
  float wA = clamp(base + (hash(cell + vec2(k * 13.7, k * 3.1)) - 0.5) * 0.6, 0.0, 1.0);
  float wB = clamp(base + (hash(cell + vec2((k + 1.0) * 13.7, (k + 1.0) * 3.1)) - 0.5) * 0.6, 0.0, 1.0);
  vec2 gA = glyph(floor(wA * (COUNT - 1.0) + 0.5), uv);
  vec2 gB = glyph(floor(wB * (COUNT - 1.0) + 0.5), uv);
  vec2 g = mix(gA, gB, blend);

  // Fade in, blooming outward from the orb.
  float reveal = smoothstep(0.0, 1.0, uFade * 2.2 - r * 0.45) * uFade;

  float a = pow(smoothstep(0.03, 1.0, I), 1.4) * present * reveal * uGain;
  float coreAmt = smoothstep(0.55, 1.1, I);
  float ink = g.r + g.g * 0.2 * coreAmt;
  // A soft ceiling, so the brightest patches level off instead of flaring.
  float alpha = uCeil * (1.0 - exp(-ink * a * 2.2 / uCeil));
  vec3 rgb = mix(uEdge, uInk, smoothstep(0.08, 0.5, I));
  rgb = mix(rgb, uCore, coreAmt * 0.7);
  outColor = vec4(rgb * alpha, alpha); // premultiplied
}`

/** A pause that lets the browser handle input and paint before the next step of start-up. */
function breathe(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: 300 })
    else setTimeout(resolve, 16)
  })
}

/**
 * Whether a system font draws kanji: 響 in the local fonts of FONT (no web font) must not come out
 * the same as a code point no font has (the missing-glyph box, or nothing).
 */
function hasLocalKanji(): boolean {
  const c = document.createElement('canvas')
  c.width = c.height = 32
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.textBaseline = 'middle'
  ctx.font = `500 24px ${FONT.replace(', "Noto Sans JP Variable"', '')}`
  const look = (ch: string): string => {
    ctx.clearRect(0, 0, 32, 32)
    ctx.fillText(ch, 2, 16)
    return ctx.getImageData(0, 0, 32, 32).data.join(',')
  }
  return look('響') !== look('\u{10FFFD}')
}

/** The glyphs from sparse to dense, by the ink each one leaves (32 px, one tiny read per glyph). */
function sortByInk(): string[] {
  const m = document.createElement('canvas')
  m.width = m.height = 32
  const mctx = m.getContext('2d', { willReadFrequently: true })!
  mctx.textAlign = 'center'
  mctx.textBaseline = 'middle'
  mctx.font = `500 22px ${FONT}`
  const inkOf = (ch: string): number => {
    mctx.clearRect(0, 0, 32, 32)
    mctx.fillText(ch, 16, 16)
    const px = mctx.getImageData(0, 0, 32, 32).data
    let sum = 0
    for (let i = 3; i < px.length; i += 4) sum += px[i]
    return sum
  }
  return GLYPHS.map((ch) => [ch, inkOf(ch)] as const)
    .sort((a, b) => a[1] - b[1])
    .map(([ch]) => ch)
}

/**
 * The atlas, as two canvases for two textures: the glyphs sorted by ink (their ink in alpha), and
 * one blurred copy of the whole sheet for the core's halo. Neither is read back on the CPU.
 */
async function buildAtlas(cancelled: () => boolean): Promise<[HTMLCanvasElement, HTMLCanvasElement] | null> {
  const sorted = sortByInk()
  await breathe()
  if (cancelled()) return null
  const rows = Math.ceil(sorted.length / ATLAS_COLS)
  const sheet = (): [HTMLCanvasElement, CanvasRenderingContext2D] => {
    const c = document.createElement('canvas')
    c.width = ATLAS_COLS * CELL
    c.height = rows * CELL
    return [c, c.getContext('2d')!]
  }
  const [sharp, sctx] = sheet()
  sctx.fillStyle = '#fff'
  sctx.textAlign = 'center'
  sctx.textBaseline = 'middle'
  sctx.font = `500 ${CELL * 0.64}px ${FONT}`
  sorted.forEach((ch, i) => {
    sctx.fillText(ch, (i % ATLAS_COLS) * CELL + CELL / 2, Math.floor(i / ATLAS_COLS) * CELL + CELL / 2)
  })
  await breathe()
  if (cancelled()) return null
  const [soft, gctx] = sheet()
  gctx.filter = `blur(${CELL * 0.1}px)`
  gctx.drawImage(sharp, 0, 0)
  return [sharp, soft]
}

/** Reads a CSS colour (any syntax the browser knows) as 0..1 RGB. */
function cssColor(value: string): [number, number, number] {
  const c = document.createElement('canvas')
  c.width = c.height = 1
  const ctx = c.getContext('2d')!
  ctx.fillStyle = value
  ctx.fillRect(0, 0, 1, 1)
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
  return [r / 255, g / 255, b / 255]
}

function shader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type)!
  gl.shaderSource(s, src)
  gl.compileShader(s)
  return s
}

function upload(gl: WebGL2RenderingContext, unit: number, source: HTMLCanvasElement): WebGLTexture {
  const tex = gl.createTexture()!
  gl.activeTexture(gl.TEXTURE0 + unit)
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
  gl.generateMipmap(gl.TEXTURE_2D)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  return tex
}

/**
 * Starts the glow on `canvas`. `onShown` is called once, after the first frame is on screen (the
 * caller fades the canvas in from there). Returns the stop function. Does nothing where WebGL2 is
 * unavailable or the shaders fail: the hero is then plain.
 */
export function startGlyphGlow(canvas: HTMLCanvasElement, onShown: () => void): () => void {
  // low-power: a dual-GPU Mac would otherwise switch GPUs for a background, a visible hitch.
  const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, antialias: false, powerPreference: 'low-power' })
  if (!gl) return () => undefined
  let disposed = false
  let raf = 0
  let visible = true
  let ready = false
  let shownAt = -1 // when the first frame was drawn: the fade-in starts there
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  const start = performance.now() - 30_000 // start somewhere into the noise, not at its origin
  const textures: WebGLTexture[] = []

  // Compile now and ask for the result later: with KHR_parallel_shader_compile the driver compiles
  // off the main thread while the atlas is drawn; without it, the first status query waits.
  const parallel = gl.getExtension('KHR_parallel_shader_compile')
  const prog = gl.createProgram()!
  const vs = shader(gl, gl.VERTEX_SHADER, VERT)
  const fs = shader(gl, gl.FRAGMENT_SHADER, FRAG)
  gl.attachShader(prog, vs)
  gl.attachShader(prog, fs)
  gl.linkProgram(prog)
  const buf = gl.createBuffer()

  const u = (n: string) => gl.getUniformLocation(prog, n)
  let uRes: WebGLUniformLocation | null = null
  let uTime: WebGLUniformLocation | null = null
  let uScale: WebGLUniformLocation | null = null
  let uCell: WebGLUniformLocation | null = null
  let uFade: WebGLUniformLocation | null = null
  let uGain: WebGLUniformLocation | null = null
  let uOrb: WebGLUniformLocation | null = null
  let uRadius: WebGLUniformLocation | null = null

  const setColors = (): void => {
    if (!ready) return
    const root = getComputedStyle(document.documentElement)
    const token = (name: string, fallback: string): [number, number, number] =>
      cssColor(root.getPropertyValue(name).trim() || fallback)
    const dark = root.colorScheme.includes('dark')
    const mix = (a: number[], b: number[], t: number): number[] => a.map((v, i) => v + (b[i] - v) * t)
    const accent = token('--k-accent', '#3e63dd')
    const accentText = token('--k-accent-text', '#3a5bc7')
    const quiet = token('--k-text-3', '#80838d')
    // Blue all the way through, never white: a muted blue at the rim, the accent in the body,
    // and at the core the accent's light text tone in dark mode (its full strength in light).
    gl.uniform3fv(u('uEdge'), mix(quiet, accent, 0.55))
    gl.uniform3fv(u('uInk'), dark ? accent : accentText)
    gl.uniform3fv(u('uCore'), dark ? mix(accentText, accent, 0.25) : accent)
    gl.uniform1f(u('uCeil'), dark ? 0.42 : 0.5)
  }

  const draw = (now: number): boolean => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const cw = canvas.clientWidth
    const w = Math.round(cw * dpr)
    const h = Math.round(canvas.clientHeight * dpr)
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
      gl.viewport(0, 0, w, h)
    }
    if (shownAt < 0) shownAt = now
    const narrow = cw < 640
    const fadeT = reduced.matches ? 1 : Math.min(1, (now - shownAt) / FADE_MS)
    gl.uniform2f(uRes, w, h)
    gl.uniform1f(uScale, dpr)
    gl.uniform1f(uCell, narrow ? 15 : 18)
    gl.uniform2f(uOrb, cw / 2, narrow ? 70 : 110)
    gl.uniform2f(uRadius, narrow ? cw * 0.8 : Math.min(cw * 0.66, 1000), narrow ? 330 : 560)
    gl.uniform1f(uGain, narrow ? 0.45 : 0.7) // a phone shows the orb larger, so dimmer
    gl.uniform1f(uFade, fadeT * fadeT * (3 - 2 * fadeT)) // ease in and out
    gl.uniform1f(uTime, (now - start) / 1000)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    return fadeT < 1
  }

  let announced = false
  const loop = (now: number): void => {
    raf = 0
    if (!ready || disposed) return
    const fading = draw(now)
    if (!announced) {
      announced = true
      // The next frame: this one is on screen by then, so the canvas never shows before it.
      requestAnimationFrame(() => !disposed && onShown())
    }
    // Under reduced motion only the (instant) still frame is drawn; `fading` is false there.
    if (visible && !document.hidden && (fading || !reduced.matches)) raf = requestAnimationFrame(loop)
  }
  const kick = (): void => {
    if (!raf && !disposed && ready) raf = requestAnimationFrame(loop)
  }

  const init = async (): Promise<void> => {
    // Only without a Japanese system font: Noto Sans JP's faces for these glyphs (network only).
    if (!hasLocalKanji()) {
      await import('@fontsource-variable/noto-sans-jp/wght.css').catch(() => undefined)
      await document.fonts.load(`500 48px "Noto Sans JP Variable"`, GLYPHS.join('')).catch(() => undefined)
      if (disposed) return
    }
    await breathe()
    if (disposed) return
    const atlas = await buildAtlas(() => disposed)
    if (!atlas || disposed) return
    if (parallel) {
      while (!gl.getProgramParameter(prog, parallel.COMPLETION_STATUS_KHR)) {
        await breathe()
        if (disposed) return
      }
    }
    // A background flourish: if the GPU path fails, log it and leave the hero plain.
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.warn(
        `GlyphGlow shader: ${gl.getShaderInfoLog(vs) || gl.getShaderInfoLog(fs) || gl.getProgramInfoLog(prog)}`
      )
      return
    }
    gl.useProgram(prog)
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    const aPos = gl.getAttribLocation(prog, 'aPos')
    gl.enableVertexAttribArray(aPos)
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0)
    uRes = u('uRes')
    uTime = u('uTime')
    uScale = u('uScale')
    uCell = u('uCell')
    uFade = u('uFade')
    uGain = u('uGain')
    uOrb = u('uOrb')
    uRadius = u('uRadius')
    textures.push(upload(gl, 0, atlas[0]))
    await breathe()
    if (disposed) return
    textures.push(upload(gl, 1, atlas[1]))
    gl.uniform1i(u('uSharp'), 0)
    gl.uniform1i(u('uSoft'), 1)
    ready = true
    setColors()
    kick()
  }
  void init()

  const io = new IntersectionObserver(([e]) => {
    visible = e.isIntersecting
    if (visible) kick()
  })
  io.observe(canvas)
  const ro = new ResizeObserver(kick)
  ro.observe(canvas)
  const onTheme = (): void => {
    setColors()
    kick()
  }
  const themeObs = new MutationObserver(onTheme)
  themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  const scheme = window.matchMedia('(prefers-color-scheme: dark)')
  scheme.addEventListener('change', onTheme)
  reduced.addEventListener('change', kick)
  document.addEventListener('visibilitychange', kick)

  return () => {
    disposed = true
    cancelAnimationFrame(raf)
    io.disconnect()
    ro.disconnect()
    themeObs.disconnect()
    scheme.removeEventListener('change', onTheme)
    reduced.removeEventListener('change', kick)
    document.removeEventListener('visibilitychange', kick)
    // Not loseContext(): the canvas keeps its context, and a remount (React strict mode) gets it back.
    for (const tex of textures) gl.deleteTexture(tex)
    gl.deleteBuffer(buf)
    gl.deleteProgram(prog)
    gl.deleteShader(vs)
    gl.deleteShader(fs)
  }
}
