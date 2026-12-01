import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { IconButton } from './Button'
import { cn } from './cn'

/** A span of days, `YYYY-MM-DD` to `YYYY-MM-DD`, both included. */
export interface DayRange {
  from: string
  to: string
}

const DAY_MS = 86_400_000
const toMs = (day: string): number => Date.parse(`${day}T00:00:00Z`)
const fromMs = (ms: number): string => new Date(ms).toISOString().slice(0, 10)
const addDays = (day: string, n: number): string => fromMs(toMs(day) + n * DAY_MS)
const monthOf = (day: string): string => `${day.slice(0, 7)}-01`
const addMonths = (month: string, n: number): string => {
  const d = new Date(toMs(month))
  d.setUTCMonth(d.getUTCMonth() + n)
  return fromMs(d.getTime())
}
/** Monday-first weekday (0 = Monday). */
const weekday = (day: string): number => (new Date(toMs(day)).getUTCDay() + 6) % 7
const order = (a: string, b: string): DayRange => (a <= b ? { from: a, to: b } : { from: b, to: a })

/**
 * A month of days for choosing a span of them: the first click picks one end, the second the
 * other (either way round), and pointing between the two shows the span as it would be. Days
 * after `max` or before `min` can't be picked; `marked` days carry a dot (days read, in Stats).
 * Arrow keys move a week or a day, Page Up/Down a month, Enter or Space picks.
 */
export function RangeCalendar({
  value,
  onChange,
  min,
  max,
  today,
  marked,
  describe,
  months = 1,
  autoFocus,
  className
}: {
  value: DayRange | null
  onChange: (range: DayRange) => void
  min?: string
  max?: string
  /** Outlined, so the person can find their place. */
  today?: string
  marked?: (day: string) => boolean
  /** The line under the days for a chosen span ("3–17 Nov · 15 days"); until one, a hint. */
  describe?: (range: DayRange) => ReactNode
  /** Months shown side by side, the last one holding the focused day. */
  months?: number
  /** Focus the chosen (or latest) day on first show. */
  autoFocus?: boolean
  className?: string
}): ReactNode {
  const [anchor, setAnchor] = useState<string | null>(null)
  const [pointed, setPointed] = useState<string | null>(null)
  const [focused, setFocused] = useState(() => value?.to ?? today ?? max ?? fromMs(Date.now()))
  // The last month shown.
  const [month, setMonth] = useState(() => monthOf(focused))
  const grid = useRef<HTMLDivElement>(null)
  const moved = useRef(false)

  const allowed = (day: string): boolean => (!min || day >= min) && (!max || day <= max)
  const clamp = (day: string): string => (min && day < min ? min : max && day > max ? max : day)

  // Each month shown: its first day and its six weeks, Monday first (days of other months blank).
  const shownMonths = useMemo(
    () =>
      Array.from({ length: months }, (_, i) => {
        const first = addMonths(month, i - months + 1)
        const start = addDays(first, -weekday(first))
        return { first, days: Array.from({ length: 42 }, (_, d) => addDays(start, d)) }
      }),
    [month, months]
  )
  const firstShown = shownMonths[0].first

  // Keyboard moves keep focus on the day moved to, across months.
  useEffect(() => {
    if (!moved.current) return
    moved.current = false
    grid.current?.querySelector<HTMLButtonElement>(`[data-day="${focused}"]`)?.focus()
  }, [focused, month])
  useEffect(() => {
    if (autoFocus) grid.current?.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus()
  }, [autoFocus])

  const shown: DayRange | null = anchor ? order(anchor, pointed ?? anchor) : value
  const pick = (day: string): void => {
    if (!allowed(day)) return
    if (!anchor) {
      setAnchor(day)
      setPointed(day)
      return
    }
    setAnchor(null)
    setPointed(null)
    onChange(order(anchor, day))
  }
  const move = (day: string): void => {
    const next = clamp(day)
    moved.current = true
    setFocused(next)
    if (anchor) setPointed(next)
    if (monthOf(next) > month) setMonth(monthOf(next))
    else if (monthOf(next) < firstShown) setMonth(addMonths(monthOf(next), months - 1))
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    const steps: Record<string, () => string> = {
      ArrowLeft: () => addDays(focused, -1),
      ArrowRight: () => addDays(focused, 1),
      ArrowUp: () => addDays(focused, -7),
      ArrowDown: () => addDays(focused, 7),
      PageUp: () => addMonths(focused, -1),
      PageDown: () => addMonths(focused, 1),
      Home: () => addDays(focused, -weekday(focused)),
      End: () => addDays(focused, 6 - weekday(focused))
    }
    const step = steps[event.key]
    if (step) {
      event.preventDefault()
      move(step())
    } else if (event.key === 'Escape' && anchor) {
      // A half-picked span is let go before the popover closes.
      event.preventDefault()
      event.stopPropagation()
      setAnchor(null)
      setPointed(null)
    }
  }

  const label = (first: string): string =>
    new Date(toMs(first)).toLocaleDateString(undefined, { timeZone: 'UTC', month: 'long', year: 'numeric' })
  const weekdays = shownMonths[0].days
    .slice(0, 7)
    .map((day) => new Date(toMs(day)).toLocaleDateString(undefined, { timeZone: 'UTC', weekday: 'narrow' }))
  const prev = addMonths(month, -1)
  const next = addMonths(month, 1)

  return (
    <div className={cn('k-calendar', className)} style={{ '--k-calendar-months': months } as CSSProperties}>
      <div
        ref={grid}
        className="k-calendar-months"
        onKeyDown={onKeyDown}
        onPointerLeave={() => anchor && setPointed(anchor)}
      >
        {shownMonths.map(({ first, days }, index) => (
          <div key={first} className="k-calendar-month">
            <div className="k-calendar-head">
              {index === 0 ? (
                <IconButton
                  label="Previous month"
                  size="sm"
                  tooltip={false}
                  disabled={Boolean(min && addDays(firstShown, -1) < min)}
                  onClick={() => setMonth(prev)}
                >
                  <ChevronLeft />
                </IconButton>
              ) : (
                <span className="k-calendar-nav-space" />
              )}
              <span className="k-calendar-title">{label(first)}</span>
              {index === months - 1 ? (
                <IconButton
                  label="Next month"
                  size="sm"
                  tooltip={false}
                  disabled={Boolean(max && next > max)}
                  onClick={() => setMonth(next)}
                >
                  <ChevronRight />
                </IconButton>
              ) : (
                <span className="k-calendar-nav-space" />
              )}
            </div>
            <div className="k-calendar-weekdays" aria-hidden>
              {weekdays.map((name, i) => (
                <span key={i}>{name}</span>
              ))}
            </div>
            <div className="k-calendar-grid" role="grid" aria-label={label(first)}>
              {days.map((day) => {
                if (monthOf(day) !== first) return <span key={day} className="k-calendar-blank" />
                const inside = Boolean(shown && day >= shown.from && day <= shown.to)
                const edge = Boolean(shown && (day === shown.from || day === shown.to))
                return (
                  <button
                    key={day}
                    type="button"
                    data-day={day}
                    className="k-calendar-day k-num"
                    tabIndex={day === focused ? 0 : -1}
                    disabled={!allowed(day)}
                    data-in-range={inside || undefined}
                    data-start={(shown && day === shown.from) || undefined}
                    data-end={(shown && day === shown.to) || undefined}
                    data-week-start={weekday(day) === 0 || day === first || undefined}
                    data-week-end={weekday(day) === 6 || addDays(day, 1).slice(0, 7) !== day.slice(0, 7) || undefined}
                    data-edge={edge || undefined}
                    data-pending={(anchor && edge) || undefined}
                    data-today={day === today || undefined}
                    data-marked={marked?.(day) || undefined}
                    aria-pressed={inside}
                    aria-label={new Date(toMs(day)).toLocaleDateString(undefined, {
                      timeZone: 'UTC',
                      weekday: 'long',
                      day: 'numeric',
                      month: 'long',
                      year: 'numeric'
                    })}
                    onPointerEnter={() => anchor && allowed(day) && setPointed(day)}
                    onFocus={() => setFocused(day)}
                    onClick={() => pick(day)}
                  >
                    {Number(day.slice(8))}
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </div>
      <p className="k-calendar-foot" aria-live="polite">
        {anchor ? 'Now pick the last day' : value && describe ? describe(value) : 'Pick the first day'}
      </p>
    </div>
  )
}
