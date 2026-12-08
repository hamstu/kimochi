import { Clipboard, Plug, Radio, ScanText } from 'lucide-react'
import { MiniWindow, VisualFrame } from './parts'

const INPUTS = [
  { name: 'OCR', detail: 'Read text from the screen', icon: ScanText },
  { name: 'Hook', detail: 'Live dialogue from the game', icon: Plug },
  { name: 'Clipboard', detail: 'Lines you copy', icon: Clipboard },
  { name: 'WebSocket', detail: 'ws://localhost:6677', icon: Radio, on: true }
]

/** Text modes for a window: OCR, Hook, Clipboard or WebSocket — all with the same overlay and Log. */
export function InputsVisual() {
  return (
    <VisualFrame>
      <MiniWindow title="Source · Text" className="w-full max-w-[20rem]">
        <p className="px-3 pt-2.5 pb-1 text-[10px] font-medium tracking-[0.06em] text-ink-3 uppercase">
          How text is read
        </p>
        <ul className="px-1.5 pb-1.5">
          {INPUTS.map(({ name, detail, icon: Icon, on }) => (
            <li
              key={name}
              className={`flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[12px] ${on ? 'bg-hover' : ''}`}
            >
              <span
                className={`grid size-3 place-items-center rounded-full border ${on ? 'border-accent' : 'border-line-strong'}`}
              >
                {on && <span className="size-1.5 rounded-full bg-accent" />}
              </span>
              <Icon size={13} className="text-ink-3" aria-hidden />
              <span className={`flex-1 ${on ? 'font-medium text-ink' : 'text-ink-2'}`}>{name}</span>
              <span className={`text-[10px] ${on ? 'font-mono text-ink-2' : 'text-ink-3'}`}>{detail}</span>
            </li>
          ))}
        </ul>
        <p className="flex items-center gap-1.5 border-t border-hairline px-3 py-2 text-[11px] text-ink-3">
          <span className="size-1.5 rounded-full bg-ok" />
          Overlay card + OCR other text
        </p>
      </MiniWindow>
    </VisualFrame>
  )
}
