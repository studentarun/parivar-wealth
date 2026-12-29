import { useEffect, useRef, useState, type InputHTMLAttributes } from 'react'

/** Keep digits and one decimal point: "₹1,23,456.75" → "123456.75". int: whole numbers only. */
export function cleanNum(s: string, int = false): string {
  let t = s.replace(/[^\d.]/g, '')
  const i = t.indexOf('.')
  if (i >= 0) t = int ? t.slice(0, i) : t.slice(0, i + 1) + t.slice(i + 1).replace(/\./g, '')
  return t
}
/** "" and "." → null */
export function toNum(s: string): number | null {
  const t = cleanNum(s)
  return t === '' || t === '.' ? null : Number(t)
}

type Base = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & { int?: boolean }

/** Text box for numbers when the screen keeps the typed text itself. */
export function NumText({ value, onChange, int, ...p }: Base & { value: string; onChange: (v: string) => void }) {
  return <input {...p} type="text" inputMode={int ? 'numeric' : 'decimal'} autoComplete="off" value={value} onChange={(e) => onChange(cleanNum(e.target.value, int))} />
}

/**
 * Number box that keeps exactly what is being typed ("7.", "7.0", "7.05") and reports the number.
 * min/max are applied when leaving the box, not on every key.
 */
export function NumInput({ value, onChange, int, min, max, onBlur, ...p }: Omit<Base, 'min' | 'max'> & { value: number | null | undefined; onChange: (v: number | null) => void; min?: number; max?: number }) {
  const show = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? '' : String(v))
  const [text, setText] = useState(() => show(value))
  const sent = useRef<number | null | undefined>(value)
  useEffect(() => {
    // changed from outside (another record, reset button), not by typing here
    // (a screen that stores an emptied box as 0 must not put a "0" back while typing)
    if (value !== sent.current && !(!value && sent.current == null)) {
      sent.current = value
      setText(show(value))
    }
  }, [value])
  const send = (n: number | null) => {
    sent.current = n
    onChange(n)
  }
  return (
    <NumText
      {...p}
      int={int}
      value={text}
      onChange={(t) => {
        setText(t)
        send(toNum(t))
      }}
      onBlur={(e) => {
        let n = toNum(text)
        if (n != null && min != null && n < min) n = min
        if (n != null && max != null && n > max) n = max
        if (n !== toNum(text)) send(n)
        setText(show(n))
        onBlur?.(e)
      }}
    />
  )
}
