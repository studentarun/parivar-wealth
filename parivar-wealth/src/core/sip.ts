import { addDays, addMonths, monthDate } from './dates'
import type { PriceBook } from './prices'
import { priceKey, type Instrument, type Sip, type TaxRules, type Txn } from './types'

/** SIP due dates after `after` (exclusive) up to `upto` (inclusive). */
export function dueDates(sip: Sip, after: string | null | undefined, upto: string): string[] {
  const out: string[] = []
  let [y, m] = sip.start_date.split('-').map(Number)
  let d = monthDate(y, m, sip.day)
  if (d < sip.start_date) {
    const n = addMonths(`${y}-${String(m).padStart(2, '0')}-01`, 1)
    ;[y, m] = n.split('-').map(Number)
    d = monthDate(y, m, sip.day)
  }
  for (let i = 0; i < 600 && d <= upto; i++) {
    if (sip.end_date && d > sip.end_date) break
    if (!after || d > after) out.push(d)
    m += 1
    if (m > 12) (m = 1), (y += 1)
    d = monthDate(y, m, sip.day)
  }
  return out
}

export const roundUnits = (u: number, kind: Instrument['kind']) => (kind === 'MF' ? Math.floor(u * 1000 + 1e-6) / 1000 : Math.floor(u + 1e-9))

/** Units allotted for an amount: MF deducts stamp duty, stocks/ETFs buy whole shares. */
export function unitsFor(amount: number, price: number, inst: Instrument, r: TaxRules, charges = 0) {
  if (inst.kind === 'MF') {
    const net = amount * (1 - r.stamp_duty / 100)
    const units = roundUnits(net / price, 'MF')
    return { units, amount }
  }
  const units = roundUnits(Math.max(0, amount - charges) / price, inst.kind)
  return { units, amount: Math.round(units * price * 100) / 100 }
}

/**
 * Fixed id for one instalment of one SIP. The nightly job and the app can both try to add the same
 * instalment; because the id is the same, the database keeps only one.
 */
export function sipTxnId(sipId: string, due: string): string {
  const str = `${sipId}|${due}`
  let hex = ''
  for (let seed = 1; seed <= 4; seed++) {
    let h = 2166136261 ^ Math.imul(seed, 0x9e3779b1)
    for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619)
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
    hex += ((h ^ (h >>> 16)) >>> 0).toString(16).padStart(8, '0')
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

const dueNote = (due: string) => `SIP instalment due ${due}`

export interface OpenInstalment {
  sip: Sip
  inst: Instrument
  due: string
  /** already in the books (typed in by hand, or came from the Excel tracker) */
  have?: Txn
}

/** Instalments that are due but not processed yet, matched against entries that are already there. */
export function openInstalments(sips: Sip[], instruments: Instrument[], existing: Txn[], today: string): OpenInstalment[] {
  const inst = new Map(instruments.map((i) => [i.id, i]))
  const buys = new Map<string, Txn[]>()
  for (const t of existing) {
    if (t.type !== 'BUY') continue
    const k = `${t.holder_id}|${t.instrument_id}`
    const g = buys.get(k)
    if (g) g.push(t)
    else buys.set(k, [t])
  }
  const claimed = new Set<string>()
  const out: OpenInstalment[] = []
  for (const sip of sips) {
    const i = inst.get(sip.instrument_id)
    if (!sip.active || !i) continue
    const mine = (buys.get(`${sip.holder_id}|${sip.instrument_id}`) ?? []).slice().sort((a, b) => a.date.localeCompare(b.date))
    const tol = i.kind === 'MF' ? 0.01 : 0.2 // whole units: the real amount differs from the SIP amount
    for (const due of dueDates(sip, sip.last_run_date, today)) {
      const have = mine.find((t) => {
        if (claimed.has(t.id)) return false
        if (t.sip_id) return t.sip_id === sip.id && (t.id === sipTxnId(sip.id, due) || t.note === dueNote(due))
        return t.date >= addDays(due, -1) && t.date <= addDays(due, 7) && Math.abs((t.amount ?? 0) - sip.amount) <= sip.amount * tol + 1
      })
      if (have) claimed.add(have.id)
      out.push({ sip, inst: i, due, have })
    }
  }
  return out
}

/** True when only weekend days lie between the due date and the price date (so no price is missing in between). */
export function noGap(due: string, priceDate: string): boolean {
  for (let d = due; d < priceDate; d = addDays(d, 1)) {
    const dow = new Date(d + 'T00:00:00Z').getUTCDay()
    if (dow !== 0 && dow !== 6) return false
  }
  return true
}

export interface SipRun {
  newTxns: Txn[]
  sipUpdates: { id: string; last_run_date: string }[]
  /** due, but the price for that date isn't available yet */
  waiting: { sip_id: string; due: string }[]
  /** amount too small to buy even one whole unit */
  tooSmall: { sip_id: string; due: string; price: number }[]
}

/**
 * Turn due SIP instalments into buy transactions using the NAV/close of the due date,
 * or the next working day if the market/AMFI had no price that day (like Groww).
 *
 * - Instalments already in the books are recognised and not added again.
 * - One missing price never blocks later instalments; the missing one is retried on the next run.
 * - strict: only allot when no working day's price is missing in between (used by the app, which
 *   may have an incomplete price history; the nightly job downloads the full history first).
 */
export function runSips(sips: Sip[], instruments: Instrument[], book: PriceBook, today: string, r: TaxRules, existing: Txn[] = [], opts: { strict?: boolean | ((inst: Instrument, due: string) => boolean) } = {}): SipRun {
  const res: SipRun = { newTxns: [], sipUpdates: [], waiting: [], tooSmall: [] }
  const last = new Map<string, string>()
  const stuck = new Set<string>()
  for (const { sip: s, inst: i, due, have } of openInstalments(sips, instruments, existing, today)) {
    if (!have) {
      const p = book.onOrAfter(priceKey(i), due, today)
      // Never allot from a price more than 7 days after the due date (data gap): wait instead.
      if (!p || p.date > addDays(due, 7) || ((typeof opts.strict === 'function' ? opts.strict(i, due) : opts.strict) && !noGap(due, p.date))) {
        res.waiting.push({ sip_id: s.id, due })
        stuck.add(s.id)
        continue
      }
      const { units, amount } = unitsFor(s.amount, p.price, i, r, Number(s.charges ?? 0))
      if (units > 0)
        res.newTxns.push({
          id: sipTxnId(s.id, due),
          holder_id: s.holder_id,
          instrument_id: s.instrument_id,
          date: p.date,
          type: 'BUY',
          units,
          price: p.price,
          amount,
          status: 'done',
          source: 'sip',
          sip_id: s.id,
          note: dueNote(due),
        })
      else res.tooSmall.push({ sip_id: s.id, due, price: p.price })
    }
    // the "done up to" date only moves while nothing before it is waiting
    if (!stuck.has(s.id)) last.set(s.id, due)
  }
  for (const [id, last_run_date] of last) res.sipUpdates.push({ id, last_run_date })
  return res
}

/** Fill pending lumpsum buys / withdrawals once the price for their date is published. */
export function fillPending(txns: Txn[], instruments: Instrument[], book: PriceBook, today: string, r: TaxRules) {
  const inst = new Map(instruments.map((i) => [i.id, i]))
  const updates: { id: string; patch: Partial<Txn> }[] = []
  for (const t of txns) {
    if (t.status !== 'pending') continue
    const i = inst.get(t.instrument_id)
    if (!i) continue
    const from = t.after_cutoff ? addDays(t.date, 1) : t.date
    const p = book.onOrAfter(priceKey(i), from, today)
    if (!p || p.date > addDays(from, 10)) continue // a price is missing in between: wait, don't use a wrong day's
    if (t.type === 'BUY') {
      const { units, amount } = unitsFor(t.amount ?? 0, p.price, i, r)
      updates.push({ id: t.id, patch: { status: 'done', date: p.date, price: p.price, units, amount } })
    } else {
      const units = t.units ?? roundUnits((t.amount ?? 0) / p.price, i.kind)
      updates.push({ id: t.id, patch: { status: 'done', date: p.date, price: p.price, units, amount: units * p.price } })
    }
  }
  return updates
}
