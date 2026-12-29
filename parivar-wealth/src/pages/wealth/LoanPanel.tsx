import { useMemo, useState } from 'react'
import { NumInput } from '../../app/num'
import { useApp } from '../../app/state'
import { Btn, Card, Field, inr, inrx, Note, ShareBar } from '../../app/ui'
import type { Asset } from '../../core/assets'
import { addDays, fmtDate } from '../../core/dates'
import { addChange, loanInput, prepaymentBenefit, runLoan, type LoanChange, type Prepayment } from '../../core/loan'
import { errText } from '../../data/store'

/** Balance, changing EMI and interest, prepayments and the yearly schedule of one loan. */
export function LoanPanel({ a }: { a: Asset }) {
  const { d, can, store, reload, toast } = useApp()
  const [form, setForm] = useState<{ kind: 'change' | 'prepay'; i: number | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const l = useMemo(() => loanInput(a.details, { override: a.value_override, updated: a.updated_at }, d.today), [a, d.today])
  const r = useMemo(() => runLoan(l, d.today), [l, d.today])
  const saved = useMemo(() => prepaymentBenefit(l, d.today), [l, d.today])
  const changes: LoanChange[] = a.details.changes ?? []
  const prepays: Prepayment[] = a.details.prepayments ?? []

  const save = async (patch: Record<string, unknown>, msg: string) => {
    setBusy(true)
    try {
      // older entries had no date for the bank balance: fix it now, so it doesn't move with later edits
      const pin = l.known && !a.details.outstanding_date ? { outstanding: l.known.amount, outstanding_date: l.known.date } : {}
      await store.update('assets', a.id, { details: { ...a.details, ...pin, ...patch }, ...(a.value_override != null ? { value_override: null } : {}) })
      setForm(null)
      toast(msg)
      await reload()
    } catch (e) {
      toast('Not saved: ' + errText(e))
    } finally {
      setBusy(false)
    }
  }
  const years = useMemo(() => {
    const m = new Map<string, { interest: number; principal: number; prepaid: number; balance: number }>()
    for (const x of r.months) {
      const y = x.date.slice(0, 4)
      const o = m.get(y) ?? { interest: 0, principal: 0, prepaid: 0, balance: 0 }
      m.set(y, { interest: o.interest + x.interest, principal: o.principal + x.principal, prepaid: o.prepaid + x.prepaid, balance: x.balance })
    }
    return [...m]
  }, [r])
  const total = l.known ? l.known.amount : l.principal
  const share = total ? Math.min(1, Math.max(0, 1 - r.balance / total)) : 0
  const edit = can('add')

  return (
    <>
      <Card title="Repayment">
        <div className="mb-1 flex justify-between text-sm">
          <span>{Math.round(share * 100)}% paid{l.known ? ` since ${fmtDate(l.known.date)}` : ''}</span>
          <span className="num text-slate-600">{inr(total - r.balance)} of {inr(total)}</span>
        </div>
        <ShareBar share={share} />
        <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
          {(
            [
              ['EMI now', r.emi ? inrx(r.emi) : 'Not entered'],
              ['Interest rate now', `${r.rate}%`],
              ['Next EMI', fmtDate(r.nextEmi)],
              ['Closes on', r.end ? fmtDate(r.end) : '—'],
              ['Interest paid so far', inr(r.interestPaid)],
              ['Interest still to pay', r.end ? inr(r.interestLeft) : '—'],
            ] as const
          ).map(([k, v]) => (
            <div key={k}>
              <dt className="text-xs text-slate-600">{k}</dt>
              <dd className="num font-medium">{v}</dd>
            </div>
          ))}
        </dl>
        {saved && saved.interest > 1 && (
          <Note tone="green" className="mt-3">
            Your prepayments save {inr(saved.interest)} interest and close the loan {saved.months} {saved.months === 1 ? 'month' : 'months'} earlier.
          </Note>
        )}
        {l.known && <p className="mt-3 text-xs text-slate-500">Counted from the bank balance of {fmtDate(l.known.date)}. Update it from a new statement at any time under Edit.</p>}
      </Card>

      <Card title="EMI and interest changes" right={edit && form?.kind !== 'change' && <Btn small onClick={() => setForm({ kind: 'change', i: null })}>Add change</Btn>}>
        {form?.kind === 'change' && (
          <ChangeForm
            key={form.i ?? 'new'}
            first={form.i == null ? null : changes[form.i]}
            rate={r.rate}
            emi={r.emi}
            today={d.today}
            busy={busy}
            onCancel={() => setForm(null)}
            onSave={(c) => save({ changes: addChange(changes.filter((_, i) => i !== form.i), c) }, 'Loan updated')}
          />
        )}
        <div className="divide-y divide-slate-100 text-sm">
          <Line title={`${l.rate}%, EMI ${l.emi ? inrx(l.emi) : 'not entered'}`} sub="At the start, and whenever no change below applies" />
          {changes.map((c, i) => (
            <Line
              key={i}
              title={[c.rate != null ? `${c.rate}%` : '', c.emi != null ? `EMI ${inrx(c.emi)}` : ''].filter(Boolean).join(', ')}
              sub={`${fmtDate(c.from)} to ${c.to ? fmtDate(c.to) : 'present'}`}
              onEdit={edit ? () => setForm({ kind: 'change', i }) : undefined}
              onDelete={edit ? () => confirm('Remove this change?') && save({ changes: changes.filter((_, k) => k !== i) }, 'Removed') : undefined}
            />
          ))}
        </div>
      </Card>

      <Card title="Prepayments" right={edit && form?.kind !== 'prepay' && <Btn small onClick={() => setForm({ kind: 'prepay', i: null })}>Add prepayment</Btn>}>
        {form?.kind === 'prepay' && (
          <PrepayForm key={form.i ?? 'new'} first={form.i == null ? null : prepays[form.i]} today={d.today} busy={busy} onCancel={() => setForm(null)} onSave={(p) => save({ prepayments: [...prepays.filter((_, i) => i !== form.i), p].sort((x, y) => x.date.localeCompare(y.date)) }, 'Prepayment saved')} />
        )}
        {!prepays.length && !form && <p className="text-sm text-slate-500">None yet. A prepayment lowers the balance from its date and closes the loan earlier.</p>}
        <div className="divide-y divide-slate-100 text-sm">
          {prepays.map((p, i) => (
            <Line
              key={i}
              title={inrx(Number(p.amount))}
              sub={fmtDate(p.date) + (l.known && p.date <= l.known.date ? ', already inside the bank balance' : p.date > d.today ? ', planned' : '')}
              onEdit={edit ? () => setForm({ kind: 'prepay', i }) : undefined}
              onDelete={edit ? () => confirm('Remove this prepayment?') && save({ prepayments: prepays.filter((_, k) => k !== i) }, 'Removed') : undefined}
            />
          ))}
        </div>
      </Card>

      {years.length > 0 && r.emi > 0 && (
        <Card>
          <details>
            <summary className="cursor-pointer text-[15px] font-semibold text-ink">Year by year</summary>
            <div className="mt-3 overflow-x-auto">
              <table className="num w-full text-sm">
                <thead className="text-xs text-slate-500">
                  <tr>
                    <th className="py-1 text-left font-medium">Year</th>
                    <th className="text-right font-medium">Interest</th>
                    <th className="text-right font-medium">Loan repaid</th>
                    <th className="text-right font-medium">Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {years.map(([y, x]) => (
                    <tr key={y} className={`border-t border-slate-100 ${y === d.today.slice(0, 4) ? 'bg-teal-50 font-medium' : ''}`}>
                      <td className="py-1.5">{y}</td>
                      <td className="text-right">{inr(x.interest, true)}</td>
                      <td className="text-right">{inr(x.principal + x.prepaid, true)}</td>
                      <td className="text-right">{inr(x.balance, true)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </Card>
      )}
    </>
  )
}

function Line({ title, sub, onEdit, onDelete }: { title: string; sub: string; onEdit?: () => void; onDelete?: () => void }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5">
      <div className="min-w-0">
        <div className="num font-medium">{title}</div>
        <div className="text-xs text-slate-500">{sub}</div>
      </div>
      <div className="flex shrink-0 gap-1">
        {onEdit && <button className="rounded px-2 py-1 text-teal-700 hover:bg-slate-100" onClick={onEdit}>Edit</button>}
        {onDelete && <button className="rounded px-2 py-1 text-rose-700 hover:bg-slate-100" onClick={onDelete}>Remove</button>}
      </div>
    </div>
  )
}

function ChangeForm({ first, rate, emi, today, busy, onSave, onCancel }: { first: LoanChange | null; rate: number; emi: number; today: string; busy: boolean; onSave: (c: LoanChange) => void; onCancel: () => void }) {
  const [from, setFrom] = useState(first?.from ?? '')
  const [present, setPresent] = useState(!first?.to)
  const [to, setTo] = useState(first?.to ?? '')
  const [r, setR] = useState<number | null>(first?.rate ?? null)
  const [e, setE] = useState<number | null>(first?.emi ?? null)
  const bad = !from ? 'Choose the From date' : !present && !to ? 'Choose the To date, or tick Present' : !present && to < from ? 'The To date is before the From date' : r == null && e == null ? 'Enter the new rate, the new EMI, or both' : ''
  return (
    <div className="mb-3 rounded-md bg-slate-50 p-3">
      <div className="grid grid-cols-2 gap-3">
        <Field label="From"><input type="date" value={from} onChange={(x) => setFrom(x.target.value)} /></Field>
        <div>
          <Field label="To">{present ? <input value="Present" disabled /> : <input type="date" min={from || undefined} value={to} onChange={(x) => setTo(x.target.value)} />}</Field>
          <label className="mt-1.5 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={present} onChange={(x) => { setPresent(x.target.checked); if (!x.target.checked && !to) setTo(today > from ? today : addDays(from, 30)) }} /> Present (still running)
          </label>
        </div>
        <Field label="Interest rate (%)" hint={`Blank = no change (now ${rate}%)`}><NumInput value={r} onChange={setR} /></Field>
        <Field label="EMI (₹ per month)" hint={`Blank = no change (now ${inrx(emi)})`}><NumInput value={e} onChange={setE} /></Field>
      </div>
      <div className="mt-3 flex items-center gap-2">
        <Btn small disabled={busy || !!bad} onClick={() => onSave({ from, to: present ? null : to, rate: r, emi: e })}>Save change</Btn>
        <Btn small variant="ghost" onClick={onCancel}>Cancel</Btn>
        {bad && <span className="text-xs text-slate-600">{bad}</span>}
      </div>
    </div>
  )
}

function PrepayForm({ first, today, busy, onSave, onCancel }: { first: Prepayment | null; today: string; busy: boolean; onSave: (p: Prepayment) => void; onCancel: () => void }) {
  const [date, setDate] = useState(first?.date ?? today)
  const [amount, setAmount] = useState<number | null>(first?.amount ?? null)
  return (
    <div className="mb-3 rounded-md bg-slate-50 p-3">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Paid on"><input type="date" value={date} onChange={(x) => setDate(x.target.value)} /></Field>
        <Field label="Amount (₹)"><NumInput value={amount} onChange={setAmount} /></Field>
      </div>
      <p className="mt-2 text-xs text-slate-600">The EMI stays the same and the loan ends earlier. If the bank lowered your EMI instead, add the new EMI as a change too.</p>
      <div className="mt-3 flex gap-2">
        <Btn small disabled={busy || !date || !amount} onClick={() => onSave({ date, amount: amount! })}>Save prepayment</Btn>
        <Btn small variant="ghost" onClick={onCancel}>Cancel</Btn>
      </div>
    </div>
  )
}
