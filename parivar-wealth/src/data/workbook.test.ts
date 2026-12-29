/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { fileInfo } from '../app/photo'
import type { Asset, AssetType } from '../core/assets'
import { reconcile, type BookTxn } from '../core/reconcile'
import { DEFAULT_RULES } from '../core/rules'
import { priceKey, type DBState, type Txn } from '../core/types'
import { flatName, openBackup, zipBackup, type BackupFile } from './backup'
import { driveScript } from './driveScript'
import { buildWorkbook } from './exportExcel'
import { openWorkbook, parseWorkbook } from './importExcel'
import { parseWealth, SHEET } from './wealthSheets'

const T = '2026-12-29'
const inst = (id: string, kind: 'MF' | 'STOCK' | 'ETF', code: string, name: string) => ({ id, kind, code, name, tax_class: 'equity' as const, category: 'Mid' as never, exit_load_pct: 0, exit_load_days: 0, keep: true })
const tx = (id: string, i: string, date: string, type: 'BUY' | 'SELL', units: number, price: number, p: Partial<Txn> = {}): Txn => ({ id, holder_id: 'h1', instrument_id: i, date, type, units, price, amount: Math.round(units * price * 100) / 100, status: 'done', source: 'manual', ...p })
const as = (id: string, type: AssetType, name: string, details: object, p: Partial<Asset> = {}): Asset => ({ id, holder_id: 'h1', type, name, details, photos: [], active: true, ...p })
const db = (): DBState => ({
  holders: [{ id: 'h1', name: 'Tarun', other_income: 0 }, { id: 'h2', name: 'Anu', other_income: 0 }],
  instruments: [inst('i1', 'MF', '1', 'Same Fund'), inst('i2', 'MF', '2', 'Same Fund'), inst('i3', 'STOCK', 'M&M', 'M&M'), inst('i4', 'ETF', 'GOLDBEES', 'GOLDBEES')],
  txns: [
    tx('a', 'i1', '2026-01-05', 'BUY', 55.482, 90.1234, { amount: 5000.5, source: 'sip' }),
    tx('b', 'i2', '2026-01-05', 'BUY', 10.001, 100, { holder_id: 'h2' }),
    tx('c', 'i1', '2026-06-05', 'SELL', 20.5, 95.5),
    tx('d', 'i3', '2025-02-10', 'BUY', 12, 2750.35),
    tx('e', 'i4', '2025-02-10', 'BUY', 100, 61.2),
    tx('f', 'i3', '2024-02-10', 'BUY', 5, 1500, { note: 'from sold sheet', source: 'import' }),
    tx('g', 'i3', '2025-03-10', 'SELL', 5, 2600, { note: 'from sold sheet', source: 'import' }),
    tx('p', 'i1', '2026-12-29', 'BUY', 0, 0, { status: 'pending', units: null, price: null, amount: 1000 }),
  ],
  sips: [], prices: [{ key: 'MF:1', date: '2026-12-28', price: 99.1 }, { key: 'NSE:M&M', date: '2026-12-26', price: 3000.5 }], rules: DEFAULT_RULES, metal: null,
  assets: [
    as('00000000-0000-4000-8000-000000000001', 'fd', 'SBI FD', { bank: 'SBI', principal: 100000.75, rate: 7.25, start_date: '2026-01-01', maturity_date: '2028-01-01', payout: 'cumulative', compounding: '4' }),
    as('00000000-0000-4000-8000-000000000002', 'gold', 'Necklace', { item: 'jewellery', grams: 10.255, purity: '22K', resale_cut_pct: 8 }, { holder_id: 'h2' }),
    as('00000000-0000-4000-8000-000000000003', 'property', 'House', { kind: 'house', area: 100, area_unit: 'sq yd (gaj)', share_pct: 50, lat: 27.59, lng: 78.05, quality: 'premium' }, { holder_id: null, value_override: 5000000, notes: 'Locker 4' }),
    as('00000000-0000-4000-8000-000000000004', 'loan', 'Home loan', { kind: 'home', principal: 3000000, rate: 9, emi: 26991.78, start_date: '2024-01-05', changes: [{ from: '2025-01-05', to: null, rate: 8.5, emi: null }], prepayments: [{ date: '2025-03-20', amount: 200000 }] }),
  ],
})
const exported = (d: DBState) => buildWorkbook({ db: d, summary: [['Net worth', 1]], values: new Map(), today: T }, d.holders.map((h) => h.name))

/** change cells in an exported workbook, then read it back */
async function edited(d: DBState, fn: (set: (sheet: string, row: number, head: string, v: unknown) => void) => void) {
  const wb = XLSX.read(await exported(d), { type: 'array' })
  fn((sheet, row, head, v) => {
    const ws = wb.Sheets[sheet]
    const R = XLSX.utils.decode_range(ws['!ref']!)
    let c = 0
    while (c <= R.e.c && ws[XLSX.utils.encode_cell({ r: 0, c })]?.v !== head) c++
    if (c > R.e.c) throw new Error('no column ' + head)
    if (v == null) delete ws[XLSX.utils.encode_cell({ r: row - 1, c })]
    else XLSX.utils.sheet_add_aoa(ws, [[v]], { origin: { r: row - 1, c } })
  })
  return parseWealth(openWorkbook(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })), d.assets, d.holders, T)
}

describe('export and upload the same workbook', () => {
  it('investments: nothing new, nothing changed', async () => {
    const d = db()
    const p = parseWorkbook(await exported(d))
    expect(p.warnings).toEqual([])
    expect(p.txns.length).toBe(7)
    const H = new Map(d.holders.map((h) => [h.id, h.name.toLowerCase()]))
    const I = new Map(d.instruments.map((i) => [i.id, priceKey(i)]))
    const r = reconcile(p.txns.map((t) => ({ ...t, holder: t.holder.toLowerCase(), key: t.instKey })), d.txns.map((t) => ({ ...t, holder: H.get(t.holder_id)!, key: I.get(t.instrument_id)! })) as BookTxn[])
    expect([r.add.length, r.update.length, r.missing.length, r.duplicates.length, r.same]).toEqual([0, 0, 0, 0, 7])
    expect(p.prices).toContainEqual({ key: 'NSE:M&M', date: '2026-12-26', price: 3000.5 })
  })
  it('wealth: nothing new, nothing changed', async () => {
    const d = db()
    const p = parseWealth(openWorkbook(await exported(d)), d.assets, d.holders, T)
    expect([p.add.length, p.update.map((u) => u.changes), p.same, p.problems]).toEqual([0, [], 4, []])
  })
  it('into an empty app: every wealth item comes back the same', async () => {
    const d = db()
    const p = parseWealth(openWorkbook(await exported(d)), [], [], T)
    expect(p.problems).toEqual([])
    expect(p.add.length).toBe(4)
    for (const a of d.assets) {
      const x = p.add.find((y) => y.row.name === a.name)!
      expect(x.row.details).toMatchObject(JSON.parse(JSON.stringify(a.details)))
      expect(x.row.value_override ?? null).toBe(a.value_override ?? null)
      expect(x.member).toBe(a.holder_id ? d.holders.find((h) => h.id === a.holder_id)!.name : null)
    }
  })
})

describe('filling the wealth sheets', () => {
  it('blank form: fill, upload, upload again', async () => {
    const buf = await buildWorkbook(null, ['Tarun', 'Anu'])
    const wb = XLSX.read(buf, { type: 'array' })
    for (const s of Object.values(SHEET)) expect(wb.SheetNames).toContain(s)
    const add = (s: string, row: Record<string, unknown>) => {
      const head = XLSX.utils.sheet_to_json<string[]>(wb.Sheets[s], { header: 1 })[0]
      for (const k of Object.keys(row)) if (!head.includes(k)) throw new Error(`${s}: ${k}`)
      XLSX.utils.sheet_add_aoa(wb.Sheets[s], [head.map((h) => row[h] ?? null)], { origin: -1 })
    }
    add('Fixed deposits', { Name: 'HDFC FD', Whose: 'anu', 'Amount deposited (₹)': '₹1,00,000.50', 'Interest rate (% per year)': 7.1, 'Start date': '05/11/2026', Interest: 'Paid out every month' })
    add('Gold', { Name: 'Chain', Whose: 'Tarun', 'Weight (grams)': 12.345, Purity: '22K (916) — most jewellery' })
    add('Gold', { Name: 'Coin', Whose: 'Family / joint', 'Weight (grams)': 'ten' , 'Notes': 'x'})
    add('Loans', { Name: 'Car', Whose: 'Tarun', 'Loan amount taken (₹)': 500000, 'Interest rate at the start (%)': 9.5, 'EMI at the start (₹ per month)': 10500, 'First EMI date': '10-Jan-2025' })
    add('Loan changes', { 'Loan name': 'car', 'From / prepaid on': '10-Jan-2026', 'To (blank = present)': 'Present', 'Interest rate (%)': 9 })
    add('Loan changes', { 'Loan name': 'Car', 'From / prepaid on': '15-Mar-2026', 'Prepayment (₹)': 25000 })
    add('Loan changes', { 'Loan name': 'Boat', 'From / prepaid on': '15-Mar-2026', 'Prepayment (₹)': 25000 })
    const file = XLSX.write(wb, { type: 'array', bookType: 'xlsx' })
    const p = parseWealth(openWorkbook(file), [], [], T)
    expect(p.add.map((x) => [x.row.name, x.member])).toEqual([['HDFC FD', 'anu'], ['Chain', 'Tarun'], ['Coin', null], ['Car', 'Tarun']])
    expect(p.add[0].row.details).toMatchObject({ principal: 100000.5, rate: 7.1, start_date: '2026-11-05', payout: 'monthly' })
    expect(p.add[1].row.details).toMatchObject({ grams: 12.345, purity: '22K' })
    expect(p.add[3].row.details).toMatchObject({ changes: [{ from: '2026-01-10', to: null, rate: 9, emi: null }], prepayments: [{ date: '2026-03-15', amount: 25000 }] })
    expect(p.problems.length).toBe(2) // "ten", and no loan named Boat
    const holders = [{ id: 'h1', name: 'Tarun', other_income: 0 }, { id: 'h2', name: 'Anu', other_income: 0 }]
    const stored = p.add.map((x, i) => ({ ...x.row, id: `n${i}`, holder_id: x.member ? holders.find((h) => h.name.toLowerCase() === x.member!.toLowerCase())!.id : null }))
    const again = parseWealth(openWorkbook(file), stored, holders, T)
    expect([again.add.length, again.update.map((u) => u.changes), again.same]).toEqual([0, [], 4])
  })
  it('one changed cell changes only that', async () => {
    const p = await edited(db(), (set) => set('Fixed deposits', 2, 'Interest rate (% per year)', 7.5))
    expect(p.update.length).toBe(1)
    expect(p.update[0].changes).toEqual(['Interest rate: 7.25 to 7.5'])
    expect(p.update[0].patch.details).toMatchObject({ rate: 7.5, principal: 100000.75, compounding: '4' })
  })
  it('blank cells and missing rows erase nothing', async () => {
    const p = await edited(db(), (set) => {
      set('Fixed deposits', 2, 'Amount deposited (₹)', null)
      set('Property', 2, 'Notes', null)
      set('Property', 2, 'Value if you know it (₹)', null)
      for (const h of ['Name', 'Whose', 'Weight (grams)', 'Purity', 'What is it?', 'Deduction when selling (%)', 'App ID (do not change)']) set('Gold', 2, h, null)
    })
    expect([p.add.length, p.update.length, p.same]).toEqual([0, 0, 3])
  })
  it('renamed row with its ID is the same item; a deleted ID still matches by name', async () => {
    const p = await edited(db(), (set) => {
      set('Gold', 2, 'Name', 'Bridal necklace')
      set('Fixed deposits', 2, 'App ID (do not change)', null)
    })
    expect(p.add.length).toBe(0)
    expect(p.update.map((u) => u.patch.name)).toEqual(['Bridal necklace'])
  })
  it('new loan rate in the sheet closes the running period and keeps the prepayment', async () => {
    const p = await edited(db(), (set) => {
      set('Loan changes', 4, 'Loan name', 'Home loan')
      set('Loan changes', 4, 'From / prepaid on', '2026-01-05')
      set('Loan changes', 4, 'Interest rate (%)', 8)
    })
    const d = p.update[0].patch.details!
    expect(d.changes).toEqual([{ from: '2025-01-05', to: '2026-01-04', rate: 8.5, emi: null }, { from: '2026-01-05', to: null, rate: 8, emi: null }])
    expect(d.prepayments.length).toBe(1)
  })
  it('7.25% typed as a percentage', () => {
    const ws = XLSX.utils.aoa_to_sheet([['Name', 'Whose', 'Interest rate (% per year)', 'Amount deposited (₹)'], ['A', 'Tarun', 0.0725, 1]])
    ws.C2.z = '0.00%'
    delete ws.C2.w
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Fixed deposits')
    expect(parseWealth(openWorkbook(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })), [], [], T).add[0].row.details.rate).toBe(7.25)
  })
})

const PATH = '2026-12/0b0e5f0e-1111-4111-8111-111111111111-FD_receipt.pdf'
const data = (): BackupFile => ({ app: 'parivar-wealth', format: 1, created_at: '2026-12-29T00:00:00Z', holders: [{ id: 'h1', name: 'T', other_income: 0 }], instruments: [], sips: [], txns: [], assets: [as('x', 'fd', 'FD', {}, { photos: [PATH, '2026-12/gone.jpg'] })], prices: [], settings: {}, users: [], photos: {} })

describe('zip backup', () => {
  it('files come back byte for byte, and missing ones are counted', async () => {
    const bytes = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7) % 256)
    const zip = await zipBackup({ data: data(), files: new Map([[PATH, new Blob([bytes])]]), missed: [] }, new ArrayBuffer(10))
    const o = await openBackup([new File([zip], 'parivar-wealth-backup-2026-12-29-0100.zip')])
    expect([o.listed, o.present]).toEqual([2, 1])
    const f = o.file(PATH)!
    expect(f.type).toBe('application/pdf')
    expect(new Uint8Array(await f.arrayBuffer())).toEqual(bytes)
    expect(o.file('2026-12/gone.jpg')).toBeNull()
  })
  it('older .json backups with photos still open', async () => {
    const d = { ...data(), photos: { [PATH]: 'data:application/pdf;base64,aGVsbG8=' } }
    const o = await openBackup([new File([JSON.stringify(d)], 'parivar-wealth-backup-2026-12-01-0100.json')])
    expect(await o.file(PATH)!.text()).toBe('hello')
  })
  it('names shown to the user', () => {
    expect(fileInfo(PATH)).toEqual({ name: 'FD_receipt.pdf', image: false })
    expect(fileInfo('data:image/jpeg;base64,xx').image).toBe(true)
    expect(flatName(PATH)).toBe(PATH.replace('/', '__'))
  })
  it('Google script is valid and holds the right settings', () => {
    const s = driveScript({ url: 'https://x.supabase.co', key: 'k', email: 'a@b.c', password: `p"'\\` })
    const cfg = new Function(`${s}; return [CONFIG, typeof setup, typeof backup]`)()
    expect(cfg).toEqual([{ url: 'https://x.supabase.co', key: 'k', email: 'a@b.c', password: `p"'\\`, folder: 'Parivar Wealth backup' }, 'function', 'function'])
  })
})

describe('updates never touch saved data', () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')
  it('publishing the app has no access to the database', () => {
    const y = read('../../../.github/workflows/deploy.yml')
    expect(y).not.toMatch(/secrets\.|service_key|db_url|psql|supabase db|\.sql/i)
  })
  it('database files only add; they never drop or empty a table', () => {
    for (const f of ['schema', 'migrate-002', 'migrate-003', 'migrate-003-storage']) {
      const sql = read(`../../supabase/${f}.sql`).replace(/--.*$/gm, '')
      expect(sql).not.toMatch(/\bdrop\s+(table|schema|column)|\btruncate\b|\bdelete\s+from\b/i)
      expect(sql).not.toMatch(/create\s+table\s+(?!if\s+not\s+exists)/i)
    }
  })
  it('the nightly job deletes nothing', () => expect(read('../../scripts/nightly.ts')).not.toMatch(/\.delete\(/))
})
