import * as XLSX from 'xlsx'
import { describe, expect, it } from 'vitest'
import { cleanNum, toNum } from '../app/num'
import { DEFAULT_RULES } from '../core/rules'
import type { DBState } from '../core/types'
import { parseBackup, planRestore, type BackupFile } from './backup'
import { parseWorkbook } from './importExcel'
import { errText } from './store'

describe('typing numbers', () => {
  it('keeps the decimal point while typing', () => {
    for (const t of ['7', '7.', '7.0', '7.05', '.5', '1234.50']) expect(cleanNum(t)).toBe(t)
  })
  it('pasted amounts', () => {
    expect(toNum('₹1,23,456.75')).toBe(123456.75)
    expect(cleanNum('1.2.3')).toBe('1.23')
    expect(cleanNum('12.9', true)).toBe('12')
    expect(toNum('.')).toBeNull()
  })
})

const book = (sheets: Record<string, unknown[][]>) => {
  const wb = XLSX.utils.book_new()
  for (const [n, d] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(d), n)
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer
}
const MF = ['In Month', 'Scheme', 'Maa/Papa/Self', 'Buy Price/NAV', 'No of Shares/Units', 'Inv Amt', 'Current Price', 'Active/Sold']
const MAP = [['Fund', 'AMFI Scheme Code', 'NAV Date', 'NAV'], ['Flexi', 1, '04-Dec-2026', 92.5]]

describe('Excel tracker', () => {
  it('skips bad rows with a reason instead of failing', () => {
    const p = parseWorkbook(book({
      'Mutual Funds': [MF, ['05/11/2026', 'Flexi', 'Tarun', 90.1234, 55.482, 5000.5, 92.5, 'Active'], ['soon', 'Flexi', 'Tarun', 90, 1, 90, 92.5, 'Active'], ['05/11/2026', 'Flexi', '', 90, 1, 90, 92.5, 'Active'], ['05/11/2026', 'Flexi', 'Anu', null, 10, null, 92.5, 'Active'], ['06/11/2026', 'Flexi', 'Anu', null, 10, '₹1,001.50', 92.5, 'Active']],
      MF_Map: MAP,
    }))
    expect(p.txns.map((t) => [t.holder, t.price, t.amount])).toEqual([['Tarun', 90.1234, 5000.5], ['Anu', 100.15, 1001.5]])
    expect(p.warnings.filter((w) => w.includes('row skipped')).length).toBe(3)
    expect(p.prices.every((x) => Number.isFinite(x.price))).toBe(true)
  })
  it('a sold fund keeps its AMFI code', () => {
    const p = parseWorkbook(book({
      'Mutual Funds': [MF, ['10/04/2025', 'Flexi', 'Papa', 30.5, 655.705, 20000, 92.5, 'Sold']],
      'Sold fundsStocks': [['IN', 'SCRIP', 'Tarun/Anu', 'Buy Price/NAV', 'No of Shares/Units', 'Inv Amt', 'OUT', 'Sell Price', 'No of Shares Sold'], ['10/04/2025', 'MUTF_IN:FLEXI_X', 'Papa', 30.5, 655.705, 20000, '11/12/2026', 41.9, 655.705]],
      MF_Map: MAP,
    }))
    expect(p.txns.map((t) => [t.type, t.instKey, t.altKey])).toEqual([['BUY', 'MF:1', 'MF:FLEXI_X'], ['SELL', 'MF:1', 'MF:FLEXI_X']])
  })
  it('says so when it is not the tracker', () => expect(parseWorkbook(book({ Sheet1: [['a']] })).warnings[0]).toMatch(/No entries found/))
})

it('database errors are readable', () => {
  expect(errText({ message: 'null value in column "price"', details: 'Failing row', code: '23502' })).toContain('null value')
  expect(errText({ message: 'new row violates row-level security policy', code: '42501' })).toContain('permission')
  expect(errText({})).not.toContain('[object')
})

describe('backup file', () => {
  const file = (): BackupFile => ({
    app: 'parivar-wealth', format: 1, created_at: '2026-12-01T00:00:00Z',
    holders: [{ id: 'h1', name: 'Tarun', other_income: 0 }, { id: 'h2', name: 'Anu', other_income: 0, clubbed_with: 'h1' }],
    instruments: [{ id: 'i1', kind: 'MF', code: '1', name: 'F', tax_class: 'equity', category: 'Mid', exit_load_pct: 0.5, exit_load_days: 30, keep: true }],
    sips: [{ id: 's1', holder_id: 'h1', instrument_id: 'i1', amount: 5000.5, day: 5, start_date: '2026-11-05', active: true }],
    txns: [{ id: 't1', holder_id: 'h1', instrument_id: 'i1', date: '2026-11-05', type: 'BUY', units: 55.482, price: 90.1234, amount: 5000.5, status: 'done', source: 'sip', sip_id: 's1' }],
    assets: [], prices: [['MF:1', '2026-11-05', 90.1234]], settings: { fire_plan: { holders: ['h1', 'joint'] }, nightly_status: { ok: true } }, users: [], photos: {},
  })
  const empty: DBState = { holders: [], instruments: [], txns: [], sips: [], prices: [], rules: DEFAULT_RULES, assets: [], metal: null }
  it('rejects wrong, cut-off and damaged files', () => {
    const f = JSON.stringify(file())
    expect(() => parseBackup(f.slice(0, 200))).toThrow(/cut off/)
    expect(() => parseBackup('{"a":1}')).toThrow(/not a Parivar/)
    const bad = file()
    bad.txns[0].holder_id = 'nobody'
    expect(() => parseBackup(JSON.stringify(bad))).toThrow(/damaged/)
  })
  it('restores everything into an empty app', () => {
    const p = planRestore(parseBackup(JSON.stringify(file())), empty, {}, 'merge')
    expect([p.holders.length, p.instruments.length, p.sips.length, p.txns.length]).toEqual([2, 1, 1, 1])
    expect(p.settings.map((x) => x[0])).toEqual(['fire_plan'])
  })
  it('restoring twice adds nothing', () => {
    const b = file()
    const p = planRestore(b, { ...empty, holders: b.holders, instruments: b.instruments, sips: b.sips, txns: b.txns }, { fire_plan: {} }, 'merge')
    expect([p.holders.length, p.instruments.length, p.sips.length, p.txns.length, p.settings.length]).toEqual([0, 0, 0, 0, 0])
  })
  it('after re-creating the database, people and funds with new ids are matched, not doubled', () => {
    const b = file()
    const db: DBState = { ...empty, holders: [{ ...b.holders[0], id: 'NEW' }], instruments: [{ ...b.instruments[0], id: 'NEWI' }], txns: [{ ...b.txns[0], id: 'z', holder_id: 'NEW', instrument_id: 'NEWI', source: 'import', sip_id: null }] }
    const m = planRestore(b, db, {}, 'merge')
    expect(m.holders).toMatchObject([{ id: 'h2', clubbed_with: 'NEW' }])
    expect([m.txns.length, m.instruments.length]).toEqual([0, 0])
    expect(m.settings[0][1]).toEqual({ holders: ['NEW', 'joint'] })
    const r = planRestore(b, db, {}, 'replace')
    expect(r.remove.txns).toEqual(['z'])
    expect(r.remove.holders).toEqual([])
    expect(r.txns[0]).toMatchObject({ holder_id: 'NEW', instrument_id: 'NEWI' })
  })
})
