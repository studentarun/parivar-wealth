// Loan balance month by month: changing EMI and interest, prepayments, or a balance from the bank.
import { addDays, addMonths, daysBetween } from './dates'

/** Rate and/or EMI that applied from … to (to empty = still running). */
export interface LoanChange {
  from: string
  to?: string | null
  rate?: number | null
  emi?: number | null
}
export interface Prepayment {
  date: string
  amount: number
}
export interface LoanInput {
  principal: number
  rate: number
  emi: number
  /** first EMI date */
  start?: string | null
  changes?: LoanChange[]
  prepayments?: Prepayment[]
  /** balance from a bank statement: the calculation restarts from here */
  known?: { date: string; amount: number } | null
  /** older entries: one prepaid total without dates */
  prepaidUndated?: number
}
export interface LoanMonth {
  date: string
  rate: number
  emi: number
  interest: number
  principal: number
  prepaid: number
  balance: number
}
export interface LoanResult {
  balance: number
  rate: number
  emi: number
  /** every month, past and coming */
  months: LoanMonth[]
  /** paid up to today, as far as the entered data covers */
  interestPaid: number
  principalPaid: number
  prepaid: number
  interestLeft: number
  monthsLeft: number
  /** last EMI date, or the date it was cleared. null = never at this EMI */
  end: string | null
  nextEmi: string | null
}

const covers = (c: LoanChange, d: string) => !!c.from && c.from <= d && (!c.to || d <= c.to)

/** Value on a date: the latest-starting period that covers it, else the loan's original figure. */
export function onDate(l: LoanInput, d: string, k: 'rate' | 'emi'): number {
  let best: LoanChange | null = null
  for (const c of l.changes ?? []) if (c[k] != null && covers(c, d) && (!best || c.from >= best.from)) best = c
  return best ? Number(best[k]) : l[k]
}

export function runLoan(l: LoanInput, today: string): LoanResult {
  const known = l.known && l.known.amount >= 0 && l.known.date ? l.known : null
  const day0 = l.start || known?.date || today
  const emiDate = (k: number) => addMonths(day0, k) // k = 0 is the first EMI
  const pre = (l.prepayments ?? []).filter((p) => p.date && p.amount > 0 && (!known || p.date > known.date)).sort((a, b) => a.date.localeCompare(b.date))
  const breaks = (l.changes ?? []).flatMap((c) => [c.from, c.to ? addDays(c.to, 1) : '']).filter(Boolean)

  let k = l.start ? 0 : 1
  if (known) while (emiDate(k) <= known.date) k++
  let prev = known && k === 0 ? known.date : emiDate(k - 1)
  let bal = known ? known.amount : l.principal
  const months: LoanMonth[] = []
  let now: number | null = null
  let end: string | null = null
  let undated = known ? 0 : l.prepaidUndated || 0
  const first = prev

  for (let n = 0; n < 720 && bal > 0; n++, k++) {
    const date = emiDate(k)
    const len = Math.max(1, daysBetween(emiDate(k - 1), date))
    // interest day by day inside the month, so a prepayment or a new rate counts from its own date
    const cuts = [...new Set([prev, ...pre.filter((p) => p.date > prev && p.date <= date).map((p) => p.date), ...breaks.filter((b) => b > prev && b < date), ...(today > prev && today < date ? [today] : []), date])].sort()
    let interest = 0
    let prepaid = 0
    for (let i = 0; i < cuts.length; i++) {
      if (i) interest += (bal * onDate(l, cuts[i - 1], 'rate') * daysBetween(cuts[i - 1], cuts[i])) / len / 1200
      for (const p of pre) if (p.date === cuts[i] && (i > 0 || (n === 0 && p.date === prev && !known))) {
        const x = Math.min(bal, p.amount)
        bal -= x
        prepaid += x
      }
      if (cuts[i] === today && today < date) {
        if (undated) {
          const x = Math.min(bal, undated)
          bal -= x
          prepaid += x
          undated = 0
        }
        now = bal
      }
    }
    if (known && n === 0) interest = (bal * onDate(l, date, 'rate')) / 1200 // the bank balance leaves out this month's interest
    const emi = onDate(l, date, 'emi')
    const paid = bal <= 0 ? 0 : Math.min(emi, bal + interest)
    const principal = paid - (bal <= 0 ? 0 : interest)
    // without an EMI nothing is paid and nothing is added: the balance waits for the figures
    if (emi > 0) bal -= principal
    if (bal < 0.5) bal = 0
    months.push({ date, rate: onDate(l, date, 'rate'), emi: paid, interest: emi > 0 ? interest : 0, principal: emi > 0 ? principal : 0, prepaid, balance: bal })
    if (date === today && undated) {
      bal = Math.max(0, bal - undated)
      undated = 0
    }
    if (date <= today) now = bal
    if (bal === 0) end = date
    prev = date
    // nothing changes any more and the balance isn't falling: it will never close
    if (date > today && emi <= interest && !breaks.some((b) => b > date) && !pre.some((p) => p.date > date)) break
  }
  const balance = now ?? (first >= today || !months.length ? bal0(l, known) : bal)
  const past = months.filter((m) => m.date <= today)
  const next = months.filter((m) => m.date > today)
  const sum = (a: LoanMonth[], f: 'interest' | 'principal') => a.reduce((s, m) => s + m[f], 0)
  return {
    balance,
    rate: onDate(l, today, 'rate'),
    emi: onDate(l, today, 'emi'),
    months,
    interestPaid: sum(past, 'interest'),
    principalPaid: sum(past, 'principal'),
    prepaid: pre.filter((p) => p.date <= today).reduce((s, p) => s + p.amount, 0) + (known ? 0 : l.prepaidUndated || 0),
    interestLeft: end ? sum(next, 'interest') : 0,
    monthsLeft: end && balance > 0 ? next.length : 0,
    end,
    nextEmi: balance > 0 && next.length && next[0].emi > 0 ? next[0].date : null,
  }
}
const bal0 = (l: LoanInput, known: { amount: number } | null) => (known ? known.amount : l.principal)

/** Interest saved and months cut by the dated prepayments (only when the whole loan is known from the start). */
export function prepaymentBenefit(l: LoanInput, today: string): { interest: number; months: number } | null {
  if (l.known || !l.prepayments?.length) return null
  const a = runLoan(l, today)
  const b = runLoan({ ...l, prepayments: [] }, today)
  if (!a.end || !b.end) return null
  const tot = (r: LoanResult) => r.months.reduce((s, m) => s + m.interest, 0)
  return { interest: tot(b) - tot(a), months: b.months.length - a.months.length }
}

/** Reads a saved loan, including ones entered before dates and periods existed. */
export function loanInput(d: Record<string, any>, extra: { override?: number | null; updated?: string | null } = {}, today = ''): LoanInput {
  const n = (v: unknown) => Number(v ?? 0) || 0
  const known = n(d.outstanding) || Math.abs(n(extra.override))
  const when = d.outstanding_date || (extra.updated ? String(extra.updated).slice(0, 10) : '') || today
  return {
    principal: n(d.principal),
    rate: n(d.rate),
    emi: n(d.emi),
    start: d.start_date || null,
    changes: Array.isArray(d.changes) ? d.changes : [],
    prepayments: Array.isArray(d.prepayments) ? d.prepayments.map((p: Prepayment) => ({ date: p.date, amount: n(p.amount) })) : [],
    known: known ? { date: when, amount: known } : null,
    prepaidUndated: n(d.prepaid),
  }
}

/** Add a period; an earlier period that is "still running" is closed the day before, if the new one replaces all of it. */
export function addChange(list: LoanChange[], c: LoanChange): LoanChange[] {
  return [
    ...list.map((x) => (!x.to && x.from < c.from && (x.rate == null || c.rate != null) && (x.emi == null || c.emi != null) ? { ...x, to: addDays(c.from, -1) } : x)),
    c,
  ].sort((a, b) => a.from.localeCompare(b.from))
}
