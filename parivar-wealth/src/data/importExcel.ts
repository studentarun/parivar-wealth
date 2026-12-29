// Reads the family's existing "Finances" Excel tracker (Summary / Stocks / Mutual Funds /
// Sold fundsStocks / MF_Map / AMFI_NAV sheets) and turns it into app records.
import * as XLSX from 'xlsx'
import { defaultExitLoad, guessCategory, guessKind, guessTaxClass } from '../core/classify'
import { toISODate, todayIST } from '../core/dates'
import { detectSips } from '../core/detect'
import { priceKey, type Instrument, type PricePoint, type SchemeRow, type Txn } from '../core/types'

export interface ImportPlan {
  holders: string[]
  instruments: Omit<Instrument, 'id'>[]
  txns: (Omit<Txn, 'id' | 'holder_id' | 'instrument_id'> & { holder: string; instKey: string; altKey?: string })[]
  prices: PricePoint[]
  sips: { holder: string; instKey: string; name: string; amount: number; day: number; last: string; count: number }[]
  schemes: SchemeRow[]
  warnings: string[]
  asOf: string
}

type Row = unknown[]
const num = (v: unknown) => (v == null || String(v).trim() === '' ? NaN : Number(String(v).replace(/[,₹\s]|Rs\.?/gi, '')))
const str = (v: unknown) => (v == null ? '' : String(v).trim())
/** same key as prices use, so a symbol is one instrument whether we call it a stock or an ETF */
const ikey = (kind: Instrument['kind'], code: string) => priceKey({ kind, code })

type Sheet = { head: string[]; rows: Row[]; first: number }
function table(wb: XLSX.WorkBook, name: string, must: string): Sheet | null {
  const sheetName = wb.SheetNames.find((n) => n.toLowerCase().replace(/\s/g, '') === name.toLowerCase().replace(/\s/g, ''))
  if (!sheetName) return null
  const all = XLSX.utils.sheet_to_json<Row>(wb.Sheets[sheetName], { header: 1, raw: true, defval: null, blankrows: true })
  const hi = all.findIndex((r) => r.some((c) => str(c).toLowerCase() === must.toLowerCase()))
  if (hi < 0) return null
  return { head: all[hi].map((c) => str(c).toLowerCase()), rows: all.slice(hi + 1), first: hi + 2 }
}
function trimRange(ws: XLSX.WorkSheet) {
  if (!ws['!ref']) return
  const r = XLSX.utils.decode_range(ws['!ref'])
  if (r.e.r < 5000) return
  let max = 0
  for (const a of Object.keys(ws)) {
    if (a[0] === '!') continue
    const c = ws[a]
    if (c.v != null && c.v !== '') max = Math.max(max, XLSX.utils.decode_cell(a).r)
  }
  r.e.r = max
  ws['!ref'] = XLSX.utils.encode_range(r)
}
const col = (head: string[], ...names: string[]) => {
  for (const n of names) {
    const i = head.indexOf(n.toLowerCase())
    if (i >= 0) return i
  }
  return -1
}

export function openWorkbook(buf: ArrayBuffer): XLSX.WorkBook {
  let wb: XLSX.WorkBook
  try {
    wb = XLSX.read(buf, { type: 'array', cellDates: false })
  } catch (e) {
    if (/password|encrypt/i.test(String(e))) throw new Error('This workbook has a password. Remove the password in Excel, save, and choose it again.')
    throw new Error('This file could not be opened as an Excel workbook. Choose the .xlsx file of your tracker.')
  }
  // A sheet formatted to the very last row would make a phone run out of memory: trim to real cells.
  for (const n of wb.SheetNames) trimRange(wb.Sheets[n])
  return wb
}

export const hasInvestments = (wb: XLSX.WorkBook) => wb.SheetNames.some((n) => ['mutualfunds', 'stocks', 'soldfundsstocks'].includes(n.toLowerCase().replace(/\s/g, '')))

export function parseWorkbook(src: ArrayBuffer | XLSX.WorkBook): ImportPlan {
  const wb = 'SheetNames' in src ? src : openWorkbook(src)
  const warnings: string[] = []
  const holders = new Set<string>()
  const insts = new Map<string, Omit<Instrument, 'id'>>()
  const txns: ImportPlan['txns'] = []
  const prices: PricePoint[] = []
  const skipped: string[] = []
  const skip = (sheet: string, row: number, why: string) => skipped.push(`${sheet} row ${row}: ${why}, row skipped`)
  const need = (sheet: string, cols: Record<string, number>) => {
    const miss = Object.entries(cols).filter(([, i]) => i < 0).map(([n]) => `"${n}"`)
    if (miss.length) warnings.push(`Sheet "${sheet}" has no column ${miss.join(', ')}. Check the heading names`)
  }
  /** units × price = amount: work out the one that is blank, or give up on the row */
  const complete = (units: number, price: number, amount: number) => {
    if (!isFinite(price) && units && isFinite(amount)) price = Math.round((Math.abs(amount) / Math.abs(units)) * 10000) / 10000
    if (!isFinite(amount)) amount = Math.abs(units) * price
    return isFinite(price) && price >= 0 && isFinite(amount) ? { price, amount } : null
  }
  /** holder|date|units → AMFI code, to recognise a fund again after it moves to the Sold sheet */
  const mfRows = new Map<string, { code: string; name: string }>()
  const mfRowKey = (h: string, d: string, u: number) => `${h.toLowerCase()}|${d}|${u.toFixed(3)}`

  // AMFI scheme list (code → proper name, latest NAV)
  const schemes: SchemeRow[] = []
  const nav = table(wb, 'AMFI_NAV', 'Scheme Code')
  if (nav) {
    const [c, n, v, d] = [col(nav.head, 'scheme code'), col(nav.head, 'scheme name'), col(nav.head, 'nav'), col(nav.head, 'nav date')]
    for (const r of nav.rows) {
      const code = str(r[c])
      const val = num(r[v])
      if (!code || !isFinite(val)) continue
      schemes.push({ code, name: str(r[n]), nav: val, nav_date: toISODate(r[d]) ?? '' })
    }
  }
  const schemeByCode = new Map(schemes.map((s) => [s.code, s]))

  // Fund name → AMFI code
  const map = new Map<string, { code: string; date: string | null; nav: number }>()
  const mfmap = table(wb, 'MF_Map', 'AMFI Scheme Code')
  if (mfmap) {
    for (const r of mfmap.rows) {
      const name = str(r[0])
      const code = str(r[1])
      if (name && code) map.set(name.toLowerCase(), { code, date: toISODate(r[2]), nav: num(r[3]) })
    }
  }
  const asOf = [...map.values()].map((m) => m.date).filter(Boolean).sort().pop() ?? todayIST()

  const addInst = (kind: 'MF' | 'STOCK' | 'ETF', code: string, name: string) => {
    const k = ikey(kind, code)
    if (!insts.has(k)) {
      const category = kind === 'STOCK' ? 'Stocks' : guessCategory(name, kind)
      const el = defaultExitLoad(kind, category)
      insts.set(k, {
        kind,
        code,
        name,
        category,
        tax_class: guessTaxClass(name, category, kind),
        exit_load_pct: el.pct,
        exit_load_days: el.days,
        keep: true,
      })
    }
    return k
  }

  // Mutual funds (active rows)
  const noCode = new Set<string>()
  const mf = table(wb, 'Mutual Funds', 'Scheme')
  if (mf) {
    const h = mf.head
    const [cD, cS, cH, cP, cU, cA, cCur, cSt] = [
      col(h, 'in month'),
      col(h, 'scheme'),
      col(h, 'maa/papa/self'),
      col(h, 'buy price/nav'),
      col(h, 'no of shares/units'),
      col(h, 'inv amt'),
      col(h, 'current price'),
      col(h, 'active/sold'),
    ]
    need('Mutual Funds', { 'In Month': cD, 'Maa/Papa/Self': cH, 'No of Shares/Units': cU })
    mf.rows.forEach((r, ix) => {
      const row = mf.first + ix
      const scheme = str(r[cS])
      if (!scheme) return
      const sold = cSt >= 0 && str(r[cSt]).toLowerCase() === 'sold'
      const m = map.get(scheme.toLowerCase())
      if (!m) {
        if (!sold && !noCode.has(scheme)) warnings.push(`No AMFI code for "${scheme}" in MF_Map, so its rows are skipped`)
        noCode.add(scheme)
        return
      }
      const holder = str(r[cH])
      const date = toISODate(r[cD])
      const units = num(r[cU])
      const sname = schemeByCode.get(m.code)?.name ?? scheme.replace(/^D\d+G\s+/, '')
      if (date && isFinite(units)) mfRows.set(mfRowKey(holder, date, units), { code: m.code, name: sname })
      if (sold) return
      if (!holder) return skip('Mutual Funds', row, 'no family member')
      if (!date) return skip('Mutual Funds', row, `date "${str(r[cD])}" not understood`)
      if (!isFinite(units)) return skip('Mutual Funds', row, 'no units')
      if (units === 0) return
      const c = complete(units, num(r[cP]), num(r[cA]))
      if (!c) return skip('Mutual Funds', row, 'no NAV or amount')
      holders.add(holder)
      const k = addInst('MF', m.code, sname)
      // negative units in the sheet = a partial redemption at that day's NAV
      if (units < 0) txns.push({ holder, instKey: k, date, type: 'SELL', units: -units, price: c.price, amount: -units * c.price, status: 'done', source: 'import', note: 'redemption' })
      else txns.push({ holder, instKey: k, date, type: 'BUY', units, price: c.price, amount: Math.abs(c.amount), status: 'done', source: 'import' })
      if (c.price > 0) prices.push({ key: `MF:${m.code}`, date, price: c.price })
      const cur = num(r[cCur])
      if (cur > 0 && m.date) prices.push({ key: `MF:${m.code}`, date: m.date, price: cur })
    })
  } else warnings.push('Sheet "Mutual Funds" not found')

  // Stocks / ETFs (current holdings)
  const st = table(wb, 'Stocks', 'SCRIP')
  if (st) {
    const h = st.head
    const [cD, cS, cH, cP, cU, cA, cCur] = [
      col(h, 'in month'),
      col(h, 'scrip'),
      col(h, 'maa/papa/self'),
      col(h, 'buy price'),
      col(h, 'no of shares'),
      col(h, 'inv amt'),
      col(h, 'current price'),
    ]
    const cPd = col(h, 'price date')
    need('Stocks', { 'In Month': cD, 'Maa/Papa/Self': cH, 'No of Shares': cU })
    st.rows.forEach((r, ix) => {
      const row = st.first + ix
      const scrip = str(r[cS])
      if (!scrip) return
      const sym = scrip.replace(/^(NSE|BOM|BSE):/i, '').toUpperCase()
      const holder = str(r[cH])
      const date = toISODate(r[cD])
      const units = num(r[cU])
      if (!holder && !date && !isFinite(units)) return // totals / notes
      if (!holder) return skip('Stocks', row, 'no family member')
      if (!date) return skip('Stocks', row, `date "${str(r[cD])}" not understood`)
      if (!isFinite(units)) return skip('Stocks', row, 'no quantity')
      if (units === 0) return
      const c = complete(units, num(r[cP]), num(r[cA]))
      if (!c) return skip('Stocks', row, 'no price or amount')
      if (/^BOM:|^BSE:/i.test(scrip)) warnings.push(`${scrip} is a BSE code. Prices come from NSE, please check this stock`)
      holders.add(holder)
      const k = addInst(guessKind(sym), sym, sym)
      if (units < 0) txns.push({ holder, instKey: k, date, type: 'SELL', units: -units, price: c.price, amount: -units * c.price, status: 'done', source: 'import', note: 'redemption' })
      else txns.push({ holder, instKey: k, date, type: 'BUY', units, price: c.price, amount: Math.abs(c.amount), status: 'done', source: 'import' })
      const cur = num(r[cCur])
      if (cur > 0) prices.push({ key: `NSE:${sym}`, date: (cPd >= 0 && toISODate(r[cPd])) || asOf, price: cur })
    })
  }

  // Sold history (buy + sell pairs) — gives realised gains for past years
  const sold = table(wb, 'Sold fundsStocks', 'OUT')
  if (sold) {
    const h = sold.head
    const [cIn, cS, cH, cP, cU, cA, cOut, cSell, cSoldU] = [
      col(h, 'in'),
      col(h, 'scrip'),
      col(h, 'tarun/anu', 'maa/papa/self'),
      col(h, 'buy price/nav'),
      col(h, 'no of shares/units'),
      col(h, 'inv amt'),
      col(h, 'out'),
      col(h, 'sell price'),
      col(h, 'no of shares sold'),
    ]
    need('Sold fundsStocks', { In: cIn, 'Tarun/Anu': cH, 'No of Shares/Units': cU, Out: cOut, 'Sell Price': cSell })
    sold.rows.forEach((r, ix) => {
      const row = sold.first + ix
      const scrip = str(r[cS])
      if (!scrip) return
      const holder = str(r[cH])
      const din = toISODate(r[cIn])
      const dout = toISODate(r[cOut])
      const units = num(r[cU])
      const sp = num(r[cSell])
      if (!holder && !din && !dout) return
      const c = complete(units, num(r[cP]), num(r[cA]))
      if (!holder) return skip('Sold', row, 'no family member')
      if (!din || !dout) return skip('Sold', row, 'IN or OUT date not understood')
      if (!(units > 0) || !isFinite(sp) || !c) return skip('Sold', row, 'units or price missing')
      holders.add(holder)
      let k: string
      let altKey: string | undefined
      if (/^MUTF_IN:/i.test(scrip)) {
        // the Sold sheet uses Google codes; find the AMFI code so the sale closes the right holding
        const g = scrip.replace(/^MUTF_IN:/i, '')
        const mapped = map.get(scrip.toLowerCase()) ?? map.get(g.toLowerCase())
        const same = mfRows.get(mfRowKey(holder, din, units))
        const code = mapped?.code ?? same?.code
        if (code) altKey = `MF:${g}`
        k = code ? addInst('MF', code, same?.name ?? schemeByCode.get(code)?.name ?? g.replace(/_/g, ' ')) : addInst('MF', g, g.replace(/_/g, ' '))
      } else {
        const named = map.get(scrip.toLowerCase())
        const sym = scrip.replace(/^(NSE|BOM|BSE):/i, '').toUpperCase()
        k = named ? addInst('MF', named.code, schemeByCode.get(named.code)?.name ?? scrip) : addInst(guessKind(sym), sym, sym)
      }
      const s2 = num(r[cSoldU])
      const su = s2 > 0 ? s2 : units
      txns.push({ holder, instKey: k, altKey, date: din, type: 'BUY', units, price: c.price, amount: Math.abs(c.amount), status: 'done', source: 'import', note: 'from sold sheet' })
      txns.push({ holder, instKey: k, altKey, date: dout, type: 'SELL', units: su, price: sp, amount: su * sp, status: 'done', source: 'import', note: 'from sold sheet' })
    })
  }

  const newest = txns.reduce((m, t) => (t.date > m ? t.date : m), asOf)
  const sips: ImportPlan['sips'] = detectSips(
    txns.filter((t) => t.type === 'BUY' && !t.note).map((t) => ({ holder: t.holder, key: t.instKey, kind: insts.get(t.instKey)!.kind, date: t.date, amount: t.amount ?? 0 })),
    newest > todayIST() ? todayIST() : newest,
  ).map((g) => ({ holder: g.holder, instKey: g.key, name: insts.get(g.key)!.name, amount: g.amount, day: g.day, last: g.last, count: g.count }))

  if (!txns.length) warnings.unshift('No entries found. Is this the Finances workbook?')
  warnings.push(...skipped)
  return { holders: [...holders], instruments: [...insts.values()], txns, prices, sips, schemes, warnings, asOf }
}
