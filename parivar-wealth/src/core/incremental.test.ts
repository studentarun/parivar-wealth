import { describe, expect, it } from 'vitest'
import { toISODate } from './dates'
import { detectSips, newSipsOnly, tidyAmount, type BuyRow } from './detect'
import { PriceBook } from './prices'
import { reconcile, type BookTxn, type SheetTxn } from './reconcile'
import { DEFAULT_RULES as R } from './rules'
import { openInstalments, roundUnits, runSips, sipTxnId } from './sip'
import type { Instrument, Sip, Txn } from './types'

describe('dates from Excel', () => {
  it('reads the usual styles', () => {
    for (const s of ['05-Nov-2026', '5 November 2026', '05/11/2026', '5.11.26', '5-Nov-26', '2026-11-05', '2026/11/5', 46331, '46331', 46331.6]) expect(toISODate(s)).toBe('2026-11-05')
  })
  it('month/day order only when day/month is impossible', () => expect(toISODate('11/25/2026')).toBe('2026-11-25'))
  it('never returns a date the database would reject', () => {
    for (const s of ['31/02/2026', '45/45/2026', 'soon', 2026, 0, '#N/A']) expect(toISODate(s)).toBeNull()
  })
})

let n = 0
const s = (p: Partial<SheetTxn>): SheetTxn => ({ holder: 'tarun', key: 'MF:1', date: '2026-11-05', type: 'BUY', units: 50, price: 100, amount: 5000, ...p })
const b = (p: Partial<BookTxn>): BookTxn => ({ id: `b${n++}`, holder_id: 'h', instrument_id: 'i', holder: 'tarun', key: 'MF:1', date: '2026-11-05', type: 'BUY', units: 50, price: 100, amount: 5000, status: 'done', source: 'import', ...p })

describe('reconcile', () => {
  it('same sheet again adds nothing', () => {
    const r = reconcile([s({}), s({ date: '2026-12-05' })], [b({}), b({ date: '2026-12-05' })])
    expect([r.add.length, r.same, r.update.length, r.duplicates.length, r.missing.length]).toEqual([0, 2, 0, 0, 0])
  })
  it('two real purchases on one day are both kept', () => {
    expect(reconcile([s({}), s({})], []).add.length).toBe(2)
    expect(reconcile([s({}), s({})], [b({})]).add.length).toBe(1)
  })
  it('different member, fund or type is never the same entry', () => {
    expect(reconcile([s({ holder: 'anu' }), s({ key: 'MF:2' }), s({ type: 'SELL' })], [b({})]).add.length).toBe(3)
  })
  it('finds copies left by an earlier double upload', () => {
    const r = reconcile([s({})], [b({}), b({})])
    expect(r.duplicates.length).toBe(1)
    expect(r.add.length).toBe(0)
  })
  it('copies of a row that has left the sheet: one is "no longer in the sheet", the rest are duplicates', () => {
    const r = reconcile([], [b({}), b({}), b({})])
    expect([r.missing.length, r.duplicates.length]).toEqual([1, 2])
  })
  it('lot split because part was sold: 100 → 60 kept + 40 sold', () => {
    const buy = { key: 'NSE:X', price: 10 }
    const r = reconcile(
      [s({ ...buy, units: 60, amount: 600 }), s({ ...buy, units: 40, amount: 400 }), s({ ...buy, type: 'SELL', units: 40, price: 12, amount: 480, date: '2026-12-10' })],
      [b({ ...buy, units: 100, amount: 1000 })],
    )
    expect(r.add.map((x) => x.type)).toEqual(['SELL'])
    expect(r.missing.length).toBe(0)
  })
  it('SIP added by the app is matched to the sheet row and corrected', () => {
    const r = reconcile([s({ date: '2026-11-06', units: 49.8, price: 100.4 })], [b({ source: 'sip', sip_id: 'x' })])
    expect(r.add.length).toBe(0)
    expect(r.update[0].patch).toMatchObject({ date: '2026-11-06', units: 49.8 })
  })
  it('waiting order is completed from the sheet', () => {
    const r = reconcile([s({})], [b({ status: 'pending', units: null, price: null, source: 'manual' })])
    expect(r.update[0].patch.status).toBe('done')
  })
  it('manual entries that are not in the sheet are left alone', () => {
    const r = reconcile([], [b({ source: 'manual' }), b({ source: 'sip' }), b({})])
    expect(r.missing.length).toBe(1)
  })
  it('sold fund saved earlier under its Google code', () => {
    expect(reconcile([s({ key: 'MF:145552', altKey: 'MF:MOTI_X' })], [b({ key: 'MF:MOTI_X' })]).add.length).toBe(0)
  })
  it('paise are respected', () => expect(reconcile([s({ units: 50.005, amount: 5000.5 })], [b({ units: 50.005, amount: 5000.5 })]).same).toBe(1))
})

describe('spotting SIPs', () => {
  const buy = (date: string, amount = 5000, p: Partial<BuyRow> = {}): BuyRow => ({ holder: 't', key: 'MF:1', kind: 'MF', date, amount, ...p })
  it('with a lumpsum in between', () => {
    expect(detectSips([buy('2026-09-07'), buy('2026-10-05'), buy('2026-10-20', 50000), buy('2026-11-05')], '2026-11-20')).toMatchObject([{ amount: 5000, day: 5, last: '2026-11-05', count: 3 }])
  })
  it('two SIPs in one fund', () => {
    const r = detectSips(['09', '10', '11'].flatMap((m) => [buy(`2026-${m}-05`), buy(`2026-${m}-20`)]), '2026-11-25')
    expect(r.map((x) => x.day).sort((a, c) => a - c)).toEqual([5, 20])
  })
  it('month-end SIP that slips into the next month', () => expect(detectSips([buy('2026-08-31'), buy('2026-09-30'), buy('2026-10-30'), buy('2026-12-01')], '2026-12-10')[0].day).toBe(30))
  it('ignores stopped SIPs and random buys', () => {
    expect(detectSips([buy('2026-05-05'), buy('2026-06-05'), buy('2026-07-06')], '2026-11-20')).toEqual([])
    expect(detectSips([buy('2026-11-01'), buy('2026-11-09'), buy('2026-11-18')], '2026-11-20')).toEqual([])
  })
  it('amounts', () => {
    expect(tidyAmount(4999.75)).toBe(5000)
    expect(tidyAmount(2249.9)).toBe(2250)
    expect(tidyAmount(5000.5)).toBe(5000.5)
  })
  it('leaves out SIPs already running, one for one', () => {
    const g = { holder: 't', key: 'MF:1', kind: 'MF' as const, amount: 5000, last: '', count: 3 }
    expect(newSipsOnly([{ ...g, day: 5 }, { ...g, day: 20 }], [{ holder: 't', key: 'MF:1', amount: 5000, day: 19 }]).map((x) => x.day)).toEqual([5])
  })
})

describe('SIP run', () => {
  const inst: Instrument = { id: 'i', kind: 'MF', code: '1', name: 'F', tax_class: 'equity', category: 'Mid', exit_load_pct: 0, exit_load_days: 0, keep: true }
  const sip: Sip = { id: 'cccccccc-0000-4000-8000-000000000001', holder_id: 'h', instrument_id: 'i', amount: 5000, day: 5, start_date: '2026-10-01', active: true, last_run_date: null }
  const book = (...d: [string, number][]) => new PriceBook(d.map(([date, price]) => ({ key: 'MF:1', date, price })))
  const full = book(['2026-10-05', 100], ['2026-11-05', 101], ['2026-12-07', 102])
  const txn = (p: Partial<Txn>): Txn => ({ id: 'x', holder_id: 'h', instrument_id: 'i', date: '2026-11-05', type: 'BUY', units: 50, price: 100, amount: 5000, status: 'done', source: 'manual', ...p })

  it('ids are valid, fixed and different per instalment', () => {
    const a = sipTxnId(sip.id, '2026-10-05')
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(a).toBe(sipTxnId(sip.id, '2026-10-05'))
    const many = new Set(Array.from({ length: 5000 }, (_, k) => sipTxnId(`${sip.id}${k % 50}`, `d${k}`)))
    expect(many.size).toBe(5000)
  })
  it('a missing price does not block later months, and is filled later without doubling', () => {
    const r1 = runSips([sip], [inst], book(['2026-11-05', 101], ['2026-12-07', 102]), '2026-12-29', R)
    expect(r1.newTxns.map((t) => t.date)).toEqual(['2026-11-05', '2026-12-07'])
    expect(r1.waiting).toEqual([{ sip_id: sip.id, due: '2026-10-05' }])
    expect(r1.sipUpdates).toEqual([])
    const r2 = runSips([sip], [inst], full, '2026-12-29', R, r1.newTxns)
    expect(r2.newTxns.map((t) => t.date)).toEqual(['2026-10-05'])
    expect(r2.sipUpdates).toEqual([{ id: sip.id, last_run_date: '2026-12-05' }])
  })
  it('an instalment already entered by hand or from Excel is not repeated', () => {
    const r = runSips([sip], [inst], full, '2026-12-29', R, [txn({ source: 'import', amount: 4999.75 })])
    expect(r.newTxns.map((t) => t.date)).toEqual(['2026-10-05', '2026-12-07'])
  })
  it('a different amount nearby is not mistaken for the instalment', () => expect(openInstalments([sip], [inst], [txn({ amount: 50000 })], '2026-11-10').some((o) => o.have)).toBe(false))
  it('two equal SIPs do not share one entry', () => {
    const r = runSips([{ ...sip, start_date: '2026-11-01' }, { ...sip, id: 'other', start_date: '2026-11-01' }], [inst], full, '2026-11-10', R, [txn({})])
    expect(r.newTxns.length).toBe(1)
  })
  it('strict: waits when a working day in between has no price', () => {
    const gap = book(['2026-11-09', 101])
    const one = { ...sip, start_date: '2026-11-01' }
    expect(runSips([one], [inst], gap, '2026-11-10', R, [], { strict: true }).newTxns.length).toBe(0)
    expect(runSips([{ ...one, day: 7 }], [inst], gap, '2026-11-10', R, [], { strict: true }).newTxns.length).toBe(1) // Sat → Mon
  })
  it('decimal amounts and exact thousandths', () => {
    const r = runSips([{ ...sip, amount: 5000.5, start_date: '2026-10-01' }], [inst], book(['2026-10-05', 88.1234]), '2026-10-06', R)
    expect(r.newTxns[0]).toMatchObject({ amount: 5000.5, units: 56.741 })
    expect(roundUnits(1.005, 'MF')).toBe(1.005)
  })
})
