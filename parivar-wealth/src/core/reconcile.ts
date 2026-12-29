// Compares the Excel tracker (or a backup file) with what the app already has, so an upload only
// adds what is new. Nothing here touches the database.
import { addDays, daysBetween } from './dates'
import type { Txn } from './types'

export interface SheetTxn {
  holder: string // lower-case name, or any id both sides share
  key: string // MF:<code> / NSE:<symbol>
  /** older code the same fund may have been saved under */
  altKey?: string
  date: string
  type: 'BUY' | 'SELL'
  units: number | null
  price: number | null
  amount: number | null
}
export interface BookTxn extends Txn {
  holder: string
  key: string
}

export interface Reconciled<S> {
  add: S[]
  same: number
  /** same purchase, but the sheet has corrected figures (e.g. actual units of an estimated SIP) */
  update: { row: BookTxn; sheet: S; patch: Partial<Txn> }[]
  /** extra copies of an entry that is in the sheet only once */
  duplicates: BookTxn[]
  /** came from an earlier upload but is no longer in the sheet */
  missing: BookTxn[]
}

type Money = { units: number | null; price: number | null; amount: number | null; type: string }
const val = (t: Money) => (t.type === 'SELL' ? (t.units ?? 0) * (t.price ?? 0) || (t.amount ?? 0) : t.amount || (t.units ?? 0) * (t.price ?? 0))
const near = (a: number, b: number, pct: number, abs = 0) => Math.abs(a - b) <= Math.max(abs, Math.max(Math.abs(a), Math.abs(b)) * pct)
const UNIT = 0.0015

/** Pick 2+ rows whose units add up to `target` (small groups only). */
function subset<T extends { units: number | null }>(rows: T[], target: number): T[] | null {
  const n = Math.min(rows.length, 10)
  let best: T[] | null = null
  for (let m = 1; m < 1 << n; m++) {
    const pick = rows.slice(0, n).filter((_, i) => m & (1 << i))
    if (pick.length < 2) continue
    if (near(pick.reduce((s, r) => s + (r.units ?? 0), 0), target, 0.0001, 0.002) && (!best || pick.length < best.length)) best = pick
  }
  return best
}

export function reconcile<S extends SheetTxn>(sheet: S[], book: BookTxn[]): Reconciled<S> {
  const res: Reconciled<S> = { add: [], same: 0, update: [], duplicates: [], missing: [] }
  const sLeft = new Set(sheet)
  const bLeft = new Set(book)
  const matched: BookTxn[] = []
  const byDay = new Map<string, BookTxn[]>()
  const byHolder = new Map<string, BookTxn[]>()
  const push = (m: Map<string, BookTxn[]>, k: string, b: BookTxn) => {
    const g = m.get(k)
    if (g) g.push(b)
    else m.set(k, [b])
  }
  for (const b of book) {
    push(byDay, `${b.holder}|${b.type}|${b.date}`, b)
    push(byHolder, `${b.holder}|${b.type}`, b)
  }
  const sameInst = (s: S, b: BookTxn) => b.key === s.key || (!!s.altKey && b.key === s.altKey)
  const onDay = (s: S) => (byDay.get(`${s.holder}|${s.type}|${s.date}`) ?? []).filter((b) => bLeft.has(b) && sameInst(s, b))
  const take = (s: S, b: BookTxn, fix: boolean) => {
    sLeft.delete(s)
    bLeft.delete(b)
    matched.push(b)
    if (fix) res.update.push({ row: b, sheet: s, patch: { date: s.date, units: s.units, price: s.price, amount: s.amount, status: 'done' } })
    else res.same++
  }

  // 1. identical
  for (const s of sheet) {
    const b = onDay(s).find((x) => (x.status === 'done' || s.units == null) && near(x.units ?? 0, s.units ?? 0, 0, UNIT) && near(val(x), val(s), 0.001, 1))
    if (b) take(s, b, false)
  }
  // 2. one lot split over several rows (part of it was sold and moved to the Sold sheet), or the reverse
  for (const rows of byDay.values())
    for (const b of rows) {
      if (!bLeft.has(b) || !b.units) continue
      const cand = [...sLeft].filter((s) => s.holder === b.holder && s.type === b.type && s.date === b.date && sameInst(s, b) && near(s.price ?? 0, b.price ?? 0, 0.02, 0.01))
      const parts = cand.length > 1 ? subset(cand, b.units) : null
      if (!parts) continue
      for (const s of parts) sLeft.delete(s)
      res.same += parts.length
      bLeft.delete(b)
      matched.push(b)
    }
  for (const s of [...sLeft]) {
    if (!s.units) continue
    const parts = subset(
      onDay(s).filter((b) => near(b.price ?? 0, s.price ?? 0, 0.02, 0.01)),
      s.units,
    )
    if (!parts) continue
    sLeft.delete(s)
    res.same++
    for (const b of parts) {
      bLeft.delete(b)
      matched.push(b)
    }
  }
  // 3. same day, one figure corrected
  for (const s of [...sLeft]) {
    const b = onDay(s).find((x) => near(x.units ?? 0, s.units ?? 0, 0.0005, UNIT) || near(val(x), val(s), 0.005, 1))
    if (b) take(s, b, true)
  }
  // 4. a few days apart: SIP instalments the app added itself, waiting orders, or a corrected date
  for (const s of [...sLeft]) {
    const b = (byHolder.get(`${s.holder}|${s.type}`) ?? [])
      .filter((x) => {
        if (!bLeft.has(x) || !sameInst(s, x)) return false
        const auto = x.source === 'sip' || x.status === 'pending'
        const span = auto ? 7 : 3
        if (x.date < addDays(s.date, -span) || x.date > addDays(s.date, span)) return false
        const tol = auto ? (s.key.startsWith('MF:') ? 0.02 : 0.25) : 0.002
        return near(val(x), val(s), tol, 1) || (!!x.units && near(x.units, s.units ?? 0, 0.0005, UNIT))
      })
      .sort((a, c) => Math.abs(daysBetween(a.date, s.date)) - Math.abs(daysBetween(c.date, s.date)))[0]
    if (b) take(s, b, true)
  }

  res.add = sheet.filter((s) => sLeft.has(s))
  for (const b of bLeft) {
    if (b.source !== 'import') continue
    const twin = [...matched, ...res.missing].some((m) => m.holder === b.holder && m.key === b.key && m.type === b.type && m.date === b.date && near(m.units ?? 0, b.units ?? 0, 0, UNIT) && near(val(m), val(b), 0.001, 1))
    ;(twin ? res.duplicates : res.missing).push(b)
  }
  return res
}
