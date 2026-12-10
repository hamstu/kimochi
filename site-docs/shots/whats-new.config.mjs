/**
 * The pictures and videos of each release's What's new (site-docs/public/whats-new/<slug>/), drawn
 * from the browser preview harness by `npm run whats-new:media` (scripts/whats-new-media.mjs).
 *
 * A shot is a docs shot (site-docs/shots/shots.config.mjs explains page, size, crop, actions, marks)
 * on a 16:9 banner: the window centred on a branded backdrop, exported at 1920×1080.
 *
 *   id       the file name: <id>.webp, and <id>.webm / <id>.mp4 with `video`
 *   canvas   the banner's size in CSS pixels, 16:9 (default [1280, 720]); smaller zooms in, since
 *            every banner is drawn at 1920 pixels wide
 *   offset   [dx, dy] moves the window off centre (room for notes on one side)
 *   theme    'dark' (default) or 'light'
 *   video    a muted loop (<id>.webm, <id>.mp4), rendered a frame at a time (scripts/whats-new-media.mjs):
 *              film       the steps, in order; each moves, then marks, then holds `after` ms:
 *                           { cursor: target, ms }      glide the pointer to a target
 *                           { click: target, ms }       glide there and press, for real
 *                           { camera: { target, zoom, fx, fy } | 'wide', ms }   zoom and pan
 *                           { note: mark }, { glow: target, radius }, { clear: true }, { hide: true }
 *              from       where the pointer starts ({ x, y, hidden })
 *              act        run the shot's own actions first (the film starts from the still's state)
 *              poster     write the still from the film, this many ms in, so the two match
 *              lead, crossfade   ms held before the first step, and blended back into the first frame
 *   html     instead of `page`, a page of its own (for pictures that are not the app)
 */

const MAIN = [900, 560]

const BOX = (fill) =>
  `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="${fill}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/></svg>`

const LINUX_PACKAGES = `<!doctype html><meta charset="utf-8"><style>
  @import '/node_modules/@fontsource-variable/figtree/wght.css';
  :root { color-scheme: dark; font-family: 'Figtree Variable', system-ui, sans-serif; }
  body { margin: 0; height: 100vh; display: grid; place-items: center; background: #111113; color: #edeef0; }
  .wrap { width: 640px; }
  h1 { margin: 0 0 6px; font-size: 22px; font-weight: 620; letter-spacing: -0.01em; }
  p.sub { margin: 0 0 22px; color: #b0b4ba; font-size: 14px; }
  .pkg { display: flex; align-items: center; gap: 16px; padding: 14px 16px; border-radius: 12px; background: #18191b; box-shadow: inset 0 0 0 1px #d3edf81d; margin-bottom: 10px; }
  .pkg.lead { background: linear-gradient(180deg, #1d2136, #18191b); box-shadow: inset 0 0 0 1px #5472e4aa, 0 10px 30px -12px #3e63dd88; }
  .icon { width: 44px; height: 44px; border-radius: 10px; display: grid; place-items: center; font-weight: 700; font-size: 13px; }
  .flatpak { background: #4a86cf; color: #fff; }
  .appimage { background: #2b2d31; color: #b0b4ba; }
  .deb { background: #2b2d31; color: #b0b4ba; }
  .name { font-size: 15px; font-weight: 560; }
  .meta { color: #80838d; font-size: 12.5px; margin-top: 2px; }
  .badge { margin-left: auto; font-size: 11.5px; font-weight: 600; color: #9eb1ff; background: #3e63dd2e; padding: 3px 8px; border-radius: 999px; }
  pre { margin: 18px 0 0; padding: 12px 14px; border-radius: 10px; background: #0b0b0d; box-shadow: inset 0 0 0 1px #d3edf81d; color: #c5cad3; font: 13px/1.5 ui-monospace, 'SF Mono', Menlo, monospace; }
  pre b { color: #7ee0a3; font-weight: 500; }
</style>
<div class="wrap">
  <h1>Kimochi 1.4 for Linux</h1>
  <p class="sub">Pick the package that suits your desktop. Each one updates itself.</p>
  <div class="pkg lead"><div class="icon flatpak">${BOX('#fff')}</div><div><div class="name">Kimochi_1.4.0_x86_64.flatpak</div><div class="meta">Flatpak · GNOME, KDE Plasma, Hyprland · x86_64 and aarch64</div></div><span class="badge">New</span></div>
  <div class="pkg"><div class="icon appimage">${BOX('#b0b4ba')}</div><div><div class="name">Kimochi_1.4.0_amd64.AppImage</div><div class="meta">AppImage · runs anywhere, Steam Deck too</div></div></div>
  <div class="pkg"><div class="icon deb">${BOX('#b0b4ba')}</div><div><div class="name">Kimochi_1.4.0_amd64.deb</div><div class="meta">Debian and Ubuntu</div></div></div>
  <pre><b>$</b> flatpak install --user Kimochi_1.4.0_x86_64.flatpak</pre>
</div>`

/**
 * Hooked text and OCR together, as line art: a game screen in thin outlines, the hooked dialogue
 * in a solid accent box, the name plate and the choices in dashed OCR boxes. The page itself is
 * transparent, so the drawing sits straight on the banner.
 */
const HOOK_AND_OCR = `<!doctype html><meta charset="utf-8"><style>
  @import '/node_modules/@fontsource-variable/figtree/wght.css';
  :root { color-scheme: dark; font-family: 'Figtree Variable', system-ui, sans-serif; }
  html, body { margin: 0; background: transparent; }
  body { width: 660px; height: 400px; position: relative; }
  .screen { position: absolute; inset: 20px; border-radius: 18px; }
  svg.art { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
  .art .line { stroke: rgb(205 212 240 / 0.42); }
  .art .soft { stroke: rgb(205 212 240 / 0.2); }
  .box { position: absolute; border-radius: 10px; color: #e8ebf7; }
  .dialogue { left: 36px; right: 36px; bottom: 28px; height: 92px; padding: 16px 22px; box-sizing: border-box;
    border: 1.5px solid #6f8cff; background: rgb(20 24 44 / 0.86); box-shadow: 0 0 0 5px rgb(111 140 255 / 0.14), 0 0 28px 2px rgb(111 140 255 / 0.25);
    font: 500 21px/1.6 'Hiragino Sans', 'Noto Sans JP', sans-serif; letter-spacing: 0.02em; }
  .nameplate { left: 50px; bottom: 132px; padding: 5px 14px; border: 1.5px dashed #5fd4b4; background: rgb(18 26 34 / 0.8);
    font: 600 16px/1.4 'Hiragino Sans', 'Noto Sans JP', sans-serif; color: #c9f3e7; }
  .choices { right: 52px; top: 48px; width: 182px; padding: 8px; box-sizing: border-box; border: 1.5px dashed #5fd4b4; background: rgb(18 26 34 / 0.72); }
  .choice { padding: 7px 12px; border-radius: 6px; font: 500 15px/1.3 'Hiragino Sans', 'Noto Sans JP', sans-serif; color: #d7f5ec; border: 1px solid rgb(95 212 180 / 0.28); }
  .choice + .choice { margin-top: 6px; }
  .tag { position: absolute; top: -11px; left: 12px; padding: 1px 8px; border-radius: 999px; font: 650 10.5px/1.6 'Figtree Variable', sans-serif; letter-spacing: 0.06em; text-transform: uppercase; }
  .tag.hook { background: #6f8cff; color: #0d1022; }
  .tag.ocr { background: #5fd4b4; color: #0b1a16; }
</style>
<div class="screen">
  <svg class="art" viewBox="0 0 620 360" fill="none" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
    <rect class="line" x="0.7" y="0.7" width="618.6" height="358.6" rx="18" />
    <circle class="line" cx="96" cy="70" r="22" />
    <path class="soft" d="M60 70h-14M146 70h-14M96 34v-12M96 118v-12" />
    <path class="line" d="M0 214 C 70 180, 120 176, 176 196 S 290 240, 360 214 S 520 168, 620 196" />
    <path class="soft" d="M0 240 C 110 222, 200 236, 300 250 S 500 238, 620 230" />
    <path class="line" d="M232 214v-58l22-24 22 24v58M244 186h20M250 156h8" />
    <circle class="line" cx="430" cy="126" r="30" />
    <path class="line" d="M372 238c6-46 28-70 58-70s52 24 58 70" />
    <path class="soft" d="M412 122c4 4 10 4 14 0M434 122c4 4 10 4 14 0M420 140c6 4 14 4 20 0" />
  </svg>
  <div class="box choices"><span class="tag ocr">OCR</span><div class="choice">本当のことを話す</div><div class="choice">黙っておく</div></div>
  <div class="box nameplate"><span class="tag ocr">OCR</span>紅莉栖</div>
  <div class="box dialogue"><span class="tag hook">Hook</span>「ねえ、さっきの話……本当なの？」</div>
</div>`

/**
 * Agent scripts: two windows side by side, each a live harness page in its own frame (targets
 * reach into them with `in`). Left, the sidebar hooking with a game's Agent script; right,
 * Settings → Text Hooker with Custom scripts on.
 */
const AGENT_SCRIPTS = `<!doctype html><meta charset="utf-8"><style>
  :root { color-scheme: dark; }
  html, body { margin: 0; background: transparent; }
  body { width: 1100px; height: 560px; display: flex; gap: 36px; align-items: center; justify-content: center; }
  .win { overflow: hidden; border-radius: 12px; background: #111113; box-shadow: 0 0 0 1px rgb(255 255 255 / 0.09), 0 24px 60px -20px rgb(0 0 0 / 0.7); }
  .win iframe { border: 0; display: block; }
  .left { width: 450px; height: 330px; }
  .left iframe { width: 900px; height: 760px; margin: -292px 0 0 -8px; }
  .right { width: 540px; height: 330px; }
  .right iframe { width: 920px; height: 700px; margin: -100px 0 0 -370px; }
</style>
<div class="win left"><iframe id="sidebar" src="/dev/panel.html?window=log&input=hook&platform=windows&agent=hooked&theme=dark&ext=ready"></iframe></div>
<div class="win right"><iframe id="settings" src="/dev/panel.html?window=settings&tab=texthooker&platform=windows&theme=dark&ext=ready"></iframe></div>`

// The Agent scripts film: how far it zooms on each window, and what it rings.
const ZOOM = 1.5
const HOOK_ITEM = { in: '#sidebar', selector: '.src-hook-menu [role="menuitem"]', index: 0, pad: 0 }
const HOOK_NOTE = 200
const SCRIPTS = { in: '#settings', selector: '.th-custom-scripts', pad: 2 }

export const RELEASES = {
  next: [
    // reading-modes (slide 1) is a hand-made screen recording, not drawn here: its .webm, .mp4 and
    // .webp were encoded from it (1920×1080, cropped to 16:9), so a run of this script leaves them alone.
    {
      // Hooked text and OCR on one screen, drawn in the site's line-art style (the home page's
      // feature visuals): the dialogue comes from the hook, the name plate and the choices by OCR.
      id: 'hook-and-ocr',
      html: HOOK_AND_OCR,
      frame: 'bare',
      size: [660, 400],
      canvas: [1152, 648],
      offset: [-150, 0],
      ready: '.screen',
      marks: [
        { type: 'note', target: '.choices', text: 'Menus, HUD and choices, read by OCR', side: 'right', offset: 92 },
        { type: 'note', target: '.nameplate', text: 'Character names, read by OCR', side: 'right', offset: 512 },
        { type: 'note', target: '.dialogue', text: 'Dialogue, hooked from the game', side: 'right', offset: 76 }
      ]
    },
    {
      id: 'quick-shot',
      page: 'panel.html?window=log&auto=0',
      size: MAIN,
      crop: { x: 0, y: 120, width: 620, height: 340 },
      canvas: [1024, 576],
      offset: [-90, 0],
      fade: ['right'],
      fadeLength: 70,
      ready: '.src-quick-shot',
      marks: [
        // A spotlight: everything else dark, the button itself lit and ringed in the accent.
        { type: 'focus', target: { selector: '.src-quick-shot', pad: 3 }, radius: 10, dim: 0.62 },
        {
          type: 'note',
          target: { selector: '.src-quick-shot', pad: 3 },
          text: 'Shift+F7 · ⌘⇧9 on Mac',
          side: 'right',
          offset: 40
        }
      ]
    },
    {
      id: 'overlay-options',
      page: 'panel.html?window=log&overlay=1',
      size: [900, 680],
      crop: { x: 0, y: 250, width: 760, height: 430 },
      canvas: [1024, 576],
      fade: ['top', 'right'],
      fadeLength: 90,
      ready: '.src-overlay-options',
      actions: [{ click: '.src-overlay-options', after: 600 }],
      marks: [
        { type: 'glow', target: { selector: '.src-overlay-options', pad: 0 }, radius: 8 },
        { type: 'glow', target: { selector: '.src-pop', pad: 0 }, radius: 10 }
      ]
    },
    {
      id: 'flatpak',
      html: LINUX_PACKAGES,
      size: [740, 450],
      canvas: [1088, 612],
      ready: '.wrap'
    },
    {
      // Agent scripts, both halves: the sidebar's Hook set to a game's Agent script (left), and
      // Settings → Text Hooker, where they are turned on and your own scripts are listed (right).
      id: 'agent-scripts',
      html: AGENT_SCRIPTS,
      frame: 'bare',
      size: [1100, 560],
      canvas: [1280, 720],
      ready: '#settings',
      settle: 2500,
      actions: [
        { waitFor: { in: '#settings', selector: '#th-custom-scripts' } },
        { waitFor: { in: '#sidebar', selector: '.src-hook-trigger' } },
        {
          run: `document.querySelector('#settings').contentDocument.querySelector('#th-custom-scripts').scrollIntoView({ block: 'center' })`,
          after: 300
        },
        { click: { in: '#settings', selector: '#th-custom-scripts' }, after: 600 },
        {
          click: { in: '#settings', selector: '[role="alertdialog"] button, .k-dialog button', text: 'Turn on' },
          after: 900
        },
        {
          run: `document.querySelector('#settings').contentDocument.querySelector('.th-custom-scripts').scrollIntoView({ block: 'end' })`,
          after: 600
        },
        // Last, so nothing closes it: the sidebar's Hook select open on the game's Agent script.
        { click: { in: '#sidebar', selector: '.src-hook-trigger' }, after: 800 }
      ],
      marks: [
        {
          type: 'glow',
          target: { in: '#sidebar', selector: '.src-hook-menu [role="menuitem"]', index: 0, pad: 0 },
          radius: 6
        },
        {
          type: 'note',
          target: { in: '#sidebar', selector: '.src-hook-menu [role="menuitem"]', index: 0 },
          text: 'Hook with the game’s script',
          side: 'top',
          offset: 150
        },
        { type: 'glow', target: { in: '#settings', selector: '.th-custom-scripts', pad: 2 }, radius: 10 },
        {
          type: 'note',
          target: { in: '#settings', selector: '.th-custom-scripts', pad: 2 },
          text: 'Or write your own',
          side: 'bottom',
          offset: 30
        }
      ],
      // Big enough to read: one window at a time, its label underneath, then the other.
      video: {
        act: true,
        from: { hidden: true },
        lead: 0,
        poster: 1200,
        crossfade: 400,
        film: [
          { camera: { target: '.left', zoom: ZOOM, fy: 0.6 }, ms: 17, after: 300 },
          {
            glow: HOOK_ITEM,
            radius: 6,
            note: { target: HOOK_ITEM, text: 'Hook with the game’s Agent script', side: 'bottom', offset: HOOK_NOTE },
            after: 3400
          },
          { clear: true, after: 600 },
          { camera: { target: '.right', zoom: ZOOM, fy: 0.6 }, ms: 1100, after: 300 },
          {
            glow: SCRIPTS,
            radius: 10,
            note: { target: SCRIPTS, text: 'Or write your own, in Settings → Text Hooker', side: 'bottom', offset: 30 },
            after: 3400
          },
          { clear: true, after: 600 },
          { camera: { target: '.left', zoom: ZOOM, fy: 0.6 }, ms: 1100, after: 0 }
        ]
      }
    }
  ]
}
