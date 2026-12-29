// Writes the whole tracker as one Excel workbook. The same file can be edited and uploaded again:
// investments use the sheet and column names of the family's "Finances" tracker.
import ExcelJS from 'exceljs'
import { ASSET_TYPES, type Asset } from '../core/assets'
import { priceKey, type DBState, type Txn } from '../core/types'
import { cellOf, columns, JOINT, LOAN_CHANGES, LOAN_COLS, SHEET, type Column } from './wealthSheets'

export interface ExportInput {
  db: DBState
  /** name → value lines for the Summary sheet */
  summary: [string, number][]
  /** asset id → value today */
  values: Map<string, number>
  today: string
}

const INK = 'FF0F5049'
const asDate = (d?: string | null) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? new Date(d.slice(0, 10) + 'T00:00:00Z') : null)
const MONEY = '#,##0.00'
const DAY = 'dd-mmm-yyyy'
type V = string | number | Date | null | { formula: string; result?: number }
interface Col {
  h: string
  w?: number
  fmt?: string
}

function sheet(wb: ExcelJS.Workbook, name: string, cols: Col[], data: V[][], tab?: string) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }], properties: tab ? { tabColor: { argb: tab } } : {} })
  ws.columns = cols.map((c) => ({ width: c.w ?? Math.min(26, Math.max(12, c.h.length * 0.75 + 4)), style: c.fmt ? { numFmt: c.fmt } : {} }))
  const h = ws.addRow(cols.map((c) => c.h))
  h.height = 34
  h.eachCell((c) => {
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: INK } }
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    c.alignment = { wrapText: true, vertical: 'middle' }
    c.numFmt = '@'
  })
  data.forEach((r) => ws.addRow(r))
  return ws
}

export async function buildWorkbook(x: ExportInput | null, holders: string[]): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'Parivar Wealth'
  const help = wb.addWorksheet('How to use')
  help.getColumn(1).width = 100
  const tips = [
    x ? 'Parivar Wealth: your full tracker' : 'Parivar Wealth: fill in your wealth',
    'Each kind of wealth has its own sheet. Fill one row for each item, then upload this file in the app under More, then Excel.',
    'You see every change before it is saved. Fill only what you know; other cells can stay blank.',
    'A blank cell never erases what the app has, and a row you remove here is not deleted in the app.',
    'Cells with a small arrow have a list to choose from. Dates like 05-Nov-2026 or 05/11/2026 both work. Type 7.25 or 7.25% for a rate.',
    'Do not change the "App ID" column. It tells the app which item a row belongs to. Leave it blank for new rows.',
    `Loans: the "${LOAN_CHANGES}" sheet takes new interest rates and EMIs with their dates, and prepayments.`,
    ...(x ? ['Mutual Funds and Stocks: one row for each purchase. Units with a minus sign are a sale. For a new fund, first add its name and AMFI code in MF_Map.', 'The Summary and SIPs sheets are only for reading. Photos and files are in the backup, not in this workbook.'] : []),
  ]
  tips.forEach((t, i) => {
    const r = help.addRow([t])
    r.getCell(1).alignment = { wrapText: true, vertical: 'top' }
    if (!i) r.font = { bold: true, size: 15, color: { argb: INK } }
  })

  if (x) investments(wb, x)

  // choices for the drop-down cells
  const lists = wb.addWorksheet('Lists', { state: 'hidden' })
  let lc = 0
  const listRef = (vals: string[]) => {
    lc++
    vals.forEach((v, i) => (lists.getCell(i + 1, lc).value = v))
    const L = lists.getColumn(lc).letter
    return `Lists!$${L}$1:$${L}$${vals.length}`
  }
  const people = listRef([...holders, JOINT])
  const name = (id: string | null) => x?.db.holders.find((h) => h.id === id)?.name ?? JOINT
  const wealth = (title: string, cols: Column[], data: V[][]) => {
    const ws = sheet(
      wb,
      title,
      cols.map((c) => ({ h: c.h, fmt: c.kind === 'date' ? DAY : c.kind === 'number' ? '#,##0.####' : '@', w: c.k === '@name' || c.k === 'name' ? 28 : undefined })),
      data,
      'FFE6B04A',
    )
    const dv = (ws as unknown as { dataValidations: { add: (r: string, v: object) => void } }).dataValidations
    cols.forEach((c, i) => {
      const L = ws.getColumn(i + 1).letter
      const range = `${L}2:${L}500`
      const tip = c.hint ? { showInputMessage: true, promptTitle: c.h.slice(0, 32), prompt: c.hint.slice(0, 250) } : {}
      if (c.kind === 'member') dv.add(range, { type: 'list', allowBlank: true, formulae: [people], showErrorMessage: false, ...tip })
      else if (c.kind === 'select') dv.add(range, { type: 'list', allowBlank: true, formulae: [listRef(c.options!.map((o) => o.label))], showErrorMessage: true, errorTitle: 'Choose from the list', error: 'Pick one of the choices.', ...tip })
      else if (c.hint) dv.add(range, { type: 'textLength', operator: 'greaterThanOrEqual', allowBlank: true, formulae: [0], ...tip })
    })
  }
  const conv = (c: Column, v: string | number | null): V => (c.kind === 'date' ? asDate(v as string) : v)
  for (const t of ASSET_TYPES) {
    const cols = columns(t.v)
    const mine = (x?.db.assets ?? []).filter((a) => a.type === t.v)
    wealth(SHEET[t.v], cols, mine.map((a) => cols.map((c) => conv(c, cellOf(a, c, name)))))
    if (t.v === 'loan') wealth(LOAN_CHANGES, LOAN_COLS, mine.flatMap((a) => loanRows(a, name)))
  }
  return (await wb.xlsx.writeBuffer()) as unknown as ArrayBuffer
}

function loanRows(a: Asset, name: (id: string | null) => string): V[][] {
  const d = a.details ?? {}
  const who = name(a.holder_id)
  return [
    ...(d.changes ?? []).map((c: any): V[] => [a.name, who, asDate(c.from), asDate(c.to), c.rate ?? null, c.emi ?? null, null, a.id]),
    ...(d.prepayments ?? []).map((p: any): V[] => [a.name, who, asDate(p.date), null, null, null, Number(p.amount), a.id]),
  ]
}

function investments(wb: ExcelJS.Workbook, { db, summary, values, today }: ExportInput) {
  const who = (id: string) => db.holders.find((h) => h.id === id)?.name ?? ''
  const inst = new Map(db.instruments.map((i) => [i.id, i]))
  const last = new Map(db.prices.map((p) => [p.key, p]))
  // names must be unique, because the sheets refer to a fund by its name
  const label = new Map<string, string>()
  const usedNames = new Set<string>()
  for (const i of db.instruments) {
    if (i.kind !== 'MF') continue
    const n = usedNames.has(i.name.trim().toLowerCase()) ? `${i.name.trim()} [${i.code}]` : i.name.trim()
    usedNames.add(n.toLowerCase())
    label.set(i.id, n)
  }

  const s = wb.addWorksheet('Summary')
  s.columns = [{ width: 38 }, { width: 20, style: { numFmt: '#,##0' } }]
  s.addRow([`As of ${today}`]).font = { bold: true }
  summary.forEach(([k, v], i) => {
    const r = s.addRow([k, Math.round(v)])
    if (i === summary.length - 1) r.font = { bold: true }
  })

  const done = db.txns.filter((t) => t.status === 'done' && t.units && inst.has(t.instrument_id)).sort((a, b) => a.date.localeCompare(b.date))
  // purchases and sales that came as a pair from the Sold sheet go back there as a pair
  const pairs: [Txn, Txn][] = []
  const paired = new Set<string>()
  const old = done.filter((t) => t.note === 'from sold sheet')
  for (const b of old) {
    if (b.type !== 'BUY') continue
    const sell = old.find((t) => t.type === 'SELL' && !paired.has(t.id) && t.holder_id === b.holder_id && t.instrument_id === b.instrument_id && t.date >= b.date && Math.abs(t.units! - b.units!) < 1e-6)
    if (!sell) continue
    paired.add(b.id).add(sell.id)
    pairs.push([b, sell])
  }
  const rest = done.filter((t) => !paired.has(t.id))
  const line = (t: Txn, r: number, tail: V[]): V[] => {
    const i = inst.get(t.instrument_id)!
    const p = last.get(priceKey(i))
    const sign = t.type === 'SELL' ? -1 : 1
    const units = sign * t.units!
    const cur = p?.price ?? null
    const buy = sign > 0 && cur != null
    const amt = t.type === 'SELL' ? units * (t.price ?? 0) : (t.amount ?? units * (t.price ?? 0))
    return [asDate(t.date), i.kind === 'MF' ? label.get(i.id)! : `NSE:${i.code}`, who(t.holder_id), t.price, units, amt, cur, ...tail, buy ? { formula: `E${r}*G${r}`, result: units * cur } : null, buy ? { formula: `E${r}*G${r}-F${r}`, result: units * cur - amt } : null]
  }
  const c = (h: string, fmt?: string, w?: number): Col => ({ h, fmt, w })
  const mf = rest.filter((t) => inst.get(t.instrument_id)!.kind === 'MF')
  sheet(wb, 'Mutual Funds', [c('In Month', DAY, 14), c('Scheme', undefined, 52), c('Maa/Papa/Self', undefined, 14), c('Buy Price/NAV', '#,##0.0000'), c('No of Shares/Units', '#,##0.000#'), c('Inv Amt', MONEY, 15), c('Current Price', '#,##0.0000'), c('Active/Sold', undefined, 12), c('Value now', MONEY, 15), c('Profit', MONEY, 15)], mf.map((t, k) => line(t, k + 2, ['Active'])), INK)
  const st = rest.filter((t) => inst.get(t.instrument_id)!.kind !== 'MF')
  sheet(wb, 'Stocks', [c('In Month', DAY, 14), c('SCRIP', undefined, 22), c('Maa/Papa/Self', undefined, 14), c('Buy Price', '#,##0.00##'), c('No of Shares', '#,##0.####'), c('Inv Amt', MONEY, 15), c('Current Price', MONEY), c('Price Date', DAY, 14), c('Value now', MONEY, 15), c('Profit', MONEY, 15)], st.map((t, k) => line(t, k + 2, [asDate(last.get(priceKey(inst.get(t.instrument_id)!))?.date)])), INK)
  sheet(
    wb,
    'Sold fundsStocks',
    [c('IN', DAY, 14), c('SCRIP', undefined, 52), c('Tarun/Anu', undefined, 14), c('Buy Price/NAV', '#,##0.0000'), c('No of Shares/Units', '#,##0.000#'), c('Inv Amt', MONEY, 15), c('OUT', DAY, 14), c('Sell Price', '#,##0.0000'), c('No of Shares Sold', '#,##0.000#'), c('Profit', MONEY, 15)],
    pairs.map(([b, e], k) => {
      const i = inst.get(b.instrument_id)!
      return [asDate(b.date), i.kind === 'MF' ? label.get(i.id)! : `NSE:${i.code}`, who(b.holder_id), b.price, b.units, b.amount, asDate(e.date), e.price, e.units, { formula: `H${k + 2}*I${k + 2}-F${k + 2}`, result: e.units! * (e.price ?? 0) - (b.amount ?? 0) }]
    }),
    INK,
  )
  sheet(wb, 'MF_Map', [c('Fund', undefined, 60), c('AMFI Scheme Code', '@', 18), c('NAV Date', DAY, 14), c('NAV', '#,##0.0000')], db.instruments.filter((i) => i.kind === 'MF').map((i) => [label.get(i.id)!, i.code, asDate(last.get(priceKey(i))?.date), last.get(priceKey(i))?.price ?? null]), INK)
  sheet(wb, 'SIPs', [c('Fund / stock', undefined, 52), c('Whose', undefined, 14), c('Monthly amount', MONEY, 16), c('Day', '0', 8), c('Started', DAY, 14), c('Last instalment', DAY, 16), c('Status', undefined, 12)], db.sips.map((p) => [inst.get(p.instrument_id)?.name ?? '', who(p.holder_id), p.amount, p.day, asDate(p.start_date), asDate(p.last_run_date), p.active ? 'Running' : 'Paused']), INK)
  sheet(wb, 'Wealth values', [c('Kind', undefined, 22), c('Name', undefined, 32), c('Whose', undefined, 16), c('Worth today', '#,##0', 18), c('Files', '0', 8)], db.assets.map((a) => [ASSET_TYPES.find((t) => t.v === a.type)?.label ?? a.type, a.name, a.holder_id ? who(a.holder_id) : JOINT, Math.round(values.get(a.id) ?? 0), a.photos?.length ?? 0]), INK)
}
