import { describe, expect, it } from 'vitest'
import { valueAsset, type Asset } from './assets'
import { addChange, loanInput, onDate, prepaymentBenefit, runLoan, type LoanInput } from './loan'

// ₹30 lakh, 9%, 20 years → EMI 26,991.78
const P = 3000000
const r = 0.0075
const EMI = (P * r * 1.0075 ** 240) / (1.0075 ** 240 - 1)
const base: LoanInput = { principal: P, rate: 9, emi: EMI, start: '2024-01-05' }
/** textbook balance after n EMIs */
const after = (n: number) => P * 1.0075 ** n - (EMI * (1.0075 ** n - 1)) / r

describe('loan', () => {
  it('goes down with every EMI, exactly as the formula says', () => {
    expect(runLoan(base, '2024-01-04').balance).toBe(P)
    expect(runLoan(base, '2024-01-05').balance).toBeCloseTo(after(1), 2)
    expect(runLoan(base, '2026-12-29').balance).toBeCloseTo(after(36), 2)
    expect(runLoan(base, '2027-01-05').balance).toBeCloseTo(after(37), 2)
  })
  it('closes after 240 EMIs and interest adds up', () => {
    const x = runLoan(base, '2026-12-29')
    expect(x.months.length).toBe(240)
    expect(x.end).toBe('2043-12-05')
    expect(x.monthsLeft).toBe(204)
    expect(x.nextEmi).toBe('2027-01-05')
    expect(x.interestPaid + x.interestLeft).toBeCloseTo(EMI * 240 - P, 0)
    expect(x.principalPaid).toBeCloseTo(P - x.balance, 2)
  })
  it('new rate and EMI count only inside their period', () => {
    const l = { ...base, changes: [{ from: '2025-01-05', to: '2025-12-31', rate: 8.5, emi: 30000 }, { from: '2026-01-01', to: null, rate: 8 }] }
    expect([onDate(l, '2025-01-04', 'rate'), onDate(l, '2025-06-01', 'rate'), onDate(l, '2026-06-01', 'rate')]).toEqual([9, 8.5, 8])
    expect([onDate(l, '2025-06-01', 'emi'), onDate(l, '2026-06-01', 'emi')]).toEqual([30000, EMI])
    // 12 months at 9% up to 5 Dec 2024, one more to 5 Jan 2025 at 9%, with the new EMI on 5 Jan 2025
    const jan = after(12) * 1.0075 - 30000
    expect(runLoan(l, '2025-01-05').balance).toBeCloseTo(jan, 2)
    expect(runLoan(l, '2025-02-05').balance).toBeCloseTo(jan * (1 + 0.085 / 12) - 30000, 2)
  })
  it('rate change in the middle of a month counts by days', () => {
    const l = { ...base, changes: [{ from: '2024-04-20', to: null, rate: 12 }] } // 5 Apr → 5 May: 15 of 30 days
    expect(runLoan(l, '2024-05-05').balance).toBeCloseTo(after(4) * (1 + (9 * 15 + 12 * 15) / 30 / 1200) - EMI, 2)
  })
  it('prepayment lowers the balance at once and saves interest from its date', () => {
    const l = { ...base, prepayments: [{ date: '2025-03-20', amount: 200000 }] }
    expect(runLoan(l, '2025-03-19').balance).toBeCloseTo(after(15), 2)
    expect(runLoan(l, '2025-03-20').balance).toBeCloseTo(after(15) - 200000, 2)
    const b = prepaymentBenefit(l, '2026-12-29')!
    expect(b.months).toBeGreaterThan(20)
    expect(b.interest).toBeGreaterThan(500000)
    const x = runLoan(l, '2026-12-29')
    expect(x.months.reduce((s, m) => s + m.principal + m.prepaid, 0)).toBeCloseTo(P, 0)
  })
  it('a prepayment on an EMI date is counted once', () => {
    const l = { ...base, prepayments: [{ date: '2025-03-05', amount: 100000 }] }
    expect(runLoan(l, '2025-03-05').balance).toBeCloseTo((after(14) - 100000) + after(14) * r - EMI, 2)
    expect(runLoan(l, '2025-03-05').months.reduce((s, m) => s + m.prepaid, 0)).toBe(100000)
  })
  it('continues from a bank balance; earlier prepayments are inside it', () => {
    const l = { ...base, known: { date: '2026-10-15', amount: 2500000 }, prepayments: [{ date: '2026-01-01', amount: 99999 }] }
    expect(runLoan(l, '2026-10-20').balance).toBe(2500000)
    const nov = 2500000 * 1.0075 - EMI
    expect(runLoan(l, '2026-11-05').balance).toBeCloseTo(nov, 2)
    expect(runLoan(l, '2026-12-29').balance).toBeCloseTo(nov * 1.0075 - EMI, 2)
  })
  it('finished loans are zero, never negative', () => {
    const l = { principal: 100000, rate: 10, emi: 20000, start: '2025-01-01' }
    const x = runLoan(l, '2026-12-29')
    expect(x.balance).toBe(0)
    expect(x.end).toBe('2025-06-01')
    expect(x.nextEmi).toBeNull()
  })
  it('month-end EMI dates', () => expect(runLoan({ ...base, start: '2024-01-31' }, '2024-02-29').balance).toBeCloseTo(after(2), 2))
  it('EMI too small or missing', () => {
    expect(runLoan({ ...base, emi: 1000 }, '2026-12-29').end).toBeNull()
    expect(runLoan({ ...base, emi: 0 }, '2026-12-29').balance).toBe(P)
  })
  it('0% loan', () => expect(runLoan({ principal: 12000, rate: 0, emi: 1000, start: '2026-01-10' }, '2026-06-30').balance).toBe(6000))
  it('a new "present" period closes the running one', () => {
    const c = addChange([{ from: '2024-01-01', to: null, rate: 9 }], { from: '2025-01-01', to: null, rate: 8 })
    expect(c[0].to).toBe('2024-12-31')
    expect(addChange([{ from: '2024-01-01', to: null, rate: 9, emi: 5 }], { from: '2025-01-01', to: null, rate: 8 })[0].to).toBeNull()
  })
})

describe('loans saved by earlier versions', () => {
  const A = (details: object, extra: Partial<Asset> = {}): Asset => ({ id: 'x', holder_id: 'h', type: 'loan', name: 'Home', details, active: true, ...extra })
  it('typed balance now goes down from the day it was saved', () => {
    const v = valueAsset(A({ outstanding: 1500000, rate: 8.5, emi: 25000 }, { updated_at: '2026-10-10T05:00:00Z' }), '2026-12-29', null)
    let b = 1500000
    for (let i = 0; i < 2; i++) b = b * (1 + 8.5 / 1200) - 25000
    expect(v.value).toBeCloseTo(-b, 2)
  })
  it('manual value of a loan is owed, not owned', () => expect(valueAsset(A({}, { value_override: 500000, updated_at: '2026-12-29' }), '2026-12-29', null).value).toBe(-500000))
  it('undated prepaid total is still taken off', () => {
    const l = loanInput({ principal: P, rate: 9, emi: EMI, start_date: '2024-01-05', prepaid: 50000 })
    expect(runLoan(l, '2026-12-29').balance).toBeCloseTo(after(36) - 50000, 2)
    expect(runLoan(l, '2026-12-05').balance).toBeCloseTo(after(36) - 50000, 2)
  })
})
