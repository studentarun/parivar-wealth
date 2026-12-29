import { daysBetween } from './dates'
import type { Kind, Sip } from './types'

export interface BuyRow {
  holder: string
  key: string
  kind: Kind
  date: string
  amount: number
}
export interface SipGuess {
  holder: string
  key: string
  kind: Kind
  amount: number
  day: number
  last: string
  count: number
}

/** ₹4,999.75 (after stamp duty) → 5000; genuine paise amounts are kept. */
export function tidyAmount(v: number): number {
  const step = Math.round(v / 50) * 50
  if (step >= v && step - v <= Math.max(0.5, step * 0.0001)) return step
  return Math.round(v * 100) / 100
}

/** Usual day of the month. Purchases slip forward over weekends, so the earliest day is the real one. */
function usualDay(dates: string[]): number {
  const days = dates.map((d) => Number(d.slice(8, 10)))
  const wraps = Math.max(...days) - Math.min(...days) > 15 // e.g. 30, 1, 30 → SIP on the 30th
  const adj = wraps ? days.map((d) => (d <= 15 ? d + 31 : d)) : days
  return Math.min(31, Math.min(...adj))
}

/**
 * Spot running monthly SIPs in a list of purchases: at least 3 similar amounts, about a month apart,
 * the latest within ~45 days. Works with lumpsums in between and with several SIPs in the same fund.
 */
export function detectSips(buys: BuyRow[], asOf: string): SipGuess[] {
  const groups = new Map<string, BuyRow[]>()
  for (const b of buys) {
    if (!(b.amount > 0) || daysBetween(b.date, asOf) > 200) continue
    const k = `${b.holder}|${b.key}`
    const g = groups.get(k)
    if (g) g.push(b)
    else groups.set(k, [b])
  }
  const out: SipGuess[] = []
  for (const g of groups.values()) {
    g.sort((a, b) => a.date.localeCompare(b.date))
    const used = new Set<BuyRow>()
    // start from the most recent purchase and walk back month by month
    for (let i = g.length - 1; i >= 0; i--) {
      const end = g[i]
      if (used.has(end) || daysBetween(end.date, asOf) > 45) continue
      const tol = end.kind === 'MF' ? 0.02 : 0.2
      const chain = [end]
      for (;;) {
        const cur = chain[0]
        const prev = g
          .filter((x) => {
            if (used.has(x) || x.date >= cur.date || Math.abs(x.amount - end.amount) > end.amount * tol) return false
            const gap = daysBetween(x.date, cur.date)
            return gap >= 24 && gap <= 37
          })
          .sort((a, b) => Math.abs(daysBetween(a.date, cur.date) - 30.4) - Math.abs(daysBetween(b.date, cur.date) - 30.4))[0]
        if (!prev) break
        chain.unshift(prev)
      }
      if (chain.length < 3) continue
      chain.forEach((x) => used.add(x))
      out.push({
        holder: end.holder,
        key: end.key,
        kind: end.kind,
        // stocks/ETFs buy whole units, so the instalment is at least the largest of the recent ones
        amount: end.kind === 'MF' ? tidyAmount(end.amount) : tidyAmount(Math.max(...chain.slice(-3).map((x) => x.amount))),
        day: usualDay(chain.map((x) => x.date)),
        last: end.date,
        count: chain.length,
      })
    }
  }
  return out
}

/** Leave out SIPs the app already runs (each known SIP cancels one guess, closest dates paired first). */
export function newSipsOnly<T extends SipGuess>(found: T[], known: (Pick<Sip, 'amount' | 'day'> & { holder: string; key: string })[]): T[] {
  const dist = (a: number, b: number) => Math.min(Math.abs(a - b), 31 - Math.abs(a - b))
  const pairs = found
    .flatMap((f) => known.filter((k) => k.holder === f.holder && k.key === f.key && Math.abs(k.amount - f.amount) <= f.amount * (f.kind === 'MF' ? 0.1 : 0.35)).map((k) => ({ f, k, d: dist(k.day, f.day) })))
    .sort((a, b) => a.d - b.d)
  const gone = new Set<T>()
  const used = new Set<unknown>()
  for (const { f, k } of pairs) {
    if (gone.has(f) || used.has(k)) continue
    gone.add(f)
    used.add(k)
  }
  return found.filter((f) => !gone.has(f))
}
