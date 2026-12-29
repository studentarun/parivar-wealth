import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { I, Icon } from './icons'

/** ₹ in Indian style. short=true → ₹12.3L / ₹1.24Cr */
export function inr(n: number | null | undefined, short = false): string {
  if (n == null || !isFinite(n)) return '—'
  const neg = n < 0
  const a = Math.abs(n)
  let s: string
  if (short && a >= 1e7) s = `₹${(a / 1e7).toFixed(2)}Cr`
  else if (short && a >= 1e5) s = `₹${(a / 1e5).toFixed(2)}L`
  else if (short && a >= 1e3) s = `₹${(a / 1e3).toFixed(1)}k`
  else s = '₹' + Math.round(a).toLocaleString('en-IN')
  return (neg ? '−' : '') + s
}
export const pct = (n: number | null | undefined, d = 1) => (n == null || !isFinite(n) ? '—' : `${n >= 0 ? '+' : '−'}${Math.abs(n * 100).toFixed(d)}%`)
export const units = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 4 })

export function Gain({ v, base, short }: { v: number; base?: number; short?: boolean }) {
  const cls = v > 0.5 ? 'text-emerald-700' : v < -0.5 ? 'text-rose-700' : 'text-slate-500'
  return (
    <span className={`num ${cls}`}>
      {v > 0 ? '+' : ''}
      {inr(v, short)}
      {base ? <span className="ml-1 text-xs">({pct(v / base)})</span> : null}
    </span>
  )
}

export function Card({ children, className = '', title, right }: { children: ReactNode; className?: string; title?: ReactNode; right?: ReactNode }) {
  return (
    <section className={`rounded-xl border border-slate-200 bg-white p-4 md:p-5 ${className}`}>
      {(title || right) && (
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
          {right}
        </div>
      )}
      {children}
    </section>
  )
}

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost' | 'danger' | 'soft'; small?: boolean }
export function Btn({ variant = 'primary', small, className = '', ...p }: BtnProps) {
  const v = {
    primary: 'bg-teal-700 text-white hover:bg-teal-800 disabled:bg-slate-300',
    soft: 'bg-teal-50 text-teal-800 hover:bg-teal-100',
    ghost: 'bg-white text-slate-700 border border-slate-300 hover:bg-slate-50',
    danger: 'bg-rose-600 text-white hover:bg-rose-700',
  }[variant]
  return <button {...p} className={`rounded-md font-medium transition-colors disabled:cursor-not-allowed ${small ? 'px-3 py-1.5 text-[13px]' : 'px-4 py-2.5 text-sm'} ${v} ${className}`} />
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-slate-600">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  )
}

export function Badge({ children, tone = 'slate' }: { children: ReactNode; tone?: 'slate' | 'green' | 'amber' | 'red' | 'blue' | 'teal' }) {
  const t = {
    slate: 'bg-slate-100 text-slate-700',
    green: 'bg-emerald-50 text-emerald-700',
    amber: 'bg-amber-50 text-amber-800',
    red: 'bg-rose-50 text-rose-700',
    blue: 'bg-sky-50 text-sky-700',
    teal: 'bg-teal-50 text-teal-800',
  }[tone]
  return <span className={`inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium ${t}`}>{children}</span>
}

export function Chips<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { v: T; label: string }[] }) {
  return (
    <div className="flex gap-2 overflow-x-auto pb-1">
      {options.map((o) => (
        <button
          key={o.v}
          onClick={() => onChange(o.v)}
          className={`whitespace-nowrap rounded-md px-3 py-1.5 text-sm ${value === o.v ? 'border border-teal-700 bg-teal-700 text-white' : 'border border-slate-300 bg-white text-slate-700'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div>
      <div className="text-xs text-slate-600">{label}</div>
      <div className="num text-lg font-semibold">{value}</div>
      {sub && <div className="text-xs">{sub}</div>}
    </div>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">{children}</div>
}

export function Page({ title, back, children, actions }: { title: string; back?: boolean; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {back && (
            <button onClick={() => history.back()} className="-ml-2 rounded-md p-1.5 text-slate-600 hover:bg-slate-200" aria-label="Back">
              <Icon d={I.back} />
            </button>
          )}
          <h1 className="text-[22px] font-semibold leading-tight text-ink">{title}</h1>
        </div>
        {actions}
      </div>
      {children}
    </div>
  )
}

/** Thin horizontal share bar (single series → one colour, value labelled in text). */
export function ShareBar({ share, tone = '#195f57' }: { share: number; tone?: string }) {
  return (
    <div className="h-1.5 w-full rounded-full bg-slate-100">
      <div className="h-1.5 rounded-full" style={{ width: `${Math.max(0, Math.min(1, share)) * 100}%`, background: tone }} />
    </div>
  )
}

/** ₹ with paise when there are any: ₹5,000 / ₹5,000.50. Use for single entries; use inr() for totals. */
export function inrx(n: number | null | undefined): string {
  if (n == null || !isFinite(n)) return '—'
  const r = Math.round(Math.abs(n) * 100) / 100
  return (n < 0 ? '−' : '') + '₹' + r.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(r) ? 0 : 2, maximumFractionDigits: 2 })
}

export function Note({ children, tone = 'amber', className = '' }: { children: ReactNode; tone?: 'amber' | 'red' | 'green'; className?: string }) {
  const t = { amber: 'border-amber-300 bg-amber-50 text-amber-900', red: 'border-rose-300 bg-rose-50 text-rose-900', green: 'border-emerald-300 bg-emerald-50 text-emerald-900' }[tone]
  return (
    <div role={tone === 'red' ? 'alert' : undefined} className={`rounded-md border p-3 text-sm ${t} ${className}`}>
      {children}
    </div>
  )
}

/** File button. Clears itself after each pick, so choosing the same file again works. */
export function FilePick({ accept, onFile, label, name, disabled }: { accept: string; onFile: (f: File) => void; label: string; name?: string; disabled?: boolean }) {
  return (
    <label className={`flex flex-wrap items-center gap-3 rounded-md border border-dashed border-slate-300 bg-slate-50 p-3 ${disabled ? 'opacity-60' : 'cursor-pointer hover:border-teal-700'}`}>
      <span className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium">{label}</span>
      <span className="min-w-0 break-all text-sm text-slate-600">{name || 'No file chosen'}</span>
      <input
        type="file"
        className="sr-only"
        accept={accept}
        disabled={disabled}
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) onFile(f)
        }}
      />
    </label>
  )
}
