import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { NumInput } from '../app/num'
import { useApp } from '../app/state'
import { Badge, Btn, Card, Empty, Field, inr, inrx, Note, Page } from '../app/ui'
import { daysBetween, fmtDate } from '../core/dates'
import { detectSips, newSipsOnly } from '../core/detect'
import { dueDates } from '../core/sip'
import type { Instrument, Sip } from '../core/types'
import { errText } from '../data/store'

export default function Sips() {
  const { db, d, visibleHolders, holderName, can, store, reload, toast, sipWaiting } = useApp()
  const [editing, setEditing] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const vis = new Set(visibleHolders.map((h) => h.id))
  const sips = db.sips.filter((s) => vis.has(s.holder_id))
  const total = sips.filter((s) => s.active).reduce((a, s) => a + s.amount, 0)
  const inst = (id: string) => db.instruments.find((i) => i.id === id)
  const next = (s: Sip) => {
    const far = `${Number(d.today.slice(0, 4)) + 1}-12-31`
    return dueDates(s, s.last_run_date && s.last_run_date > d.today ? s.last_run_date : d.today, far)[0]
  }
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    if (busy) return
    setBusy(true)
    try {
      await fn()
      setEditing(null)
      toast(msg)
      await reload()
    } catch (e) {
      toast('Not saved: ' + errText(e))
    } finally {
      setBusy(false)
    }
  }
  // regular monthly purchases that have no SIP here yet
  const found = useMemo(() => {
    const kind = new Map(db.instruments.map((i) => [i.id, i.kind]))
    const buys = db.txns
      .filter((t) => t.type === 'BUY' && t.status === 'done' && t.source !== 'sip' && t.note !== 'from sold sheet' && kind.has(t.instrument_id))
      .map((t) => ({ holder: t.holder_id, key: t.instrument_id, kind: kind.get(t.instrument_id)!, date: t.date, amount: t.amount ?? 0 }))
    return newSipsOnly(detectSips(buys, d.today), db.sips.map((s) => ({ amount: s.amount, day: s.day, holder: s.holder_id, key: s.instrument_id })))
  }, [db, d.today]).filter((f) => vis.has(f.holder))

  return (
    <Page title="SIPs" back actions={can('add') && <Link to="/invest?mode=sip"><Btn small>New SIP</Btn></Link>}>
      <Card>
        <div className="text-sm text-slate-600">Running SIPs</div>
        <div className="num text-2xl font-semibold">{inrx(total)} <span className="text-base font-normal text-slate-600">a month</span></div>
        <p className="mt-2 text-sm text-slate-600">
          Instalments are added by themselves at the NAV or closing price of their date, or of the next working day. The price arrives at night, so an instalment usually shows up the next morning.
        </p>
      </Card>

      {sipWaiting.length > 0 && <Waiting />}

      {found.length > 0 && can('add') && (
        <Card title="These look like SIPs">
          <p className="mb-1 text-sm text-slate-600">You buy these every month, but no SIP is set up for them. Start one and the app adds future instalments itself.</p>
          <div className="divide-y divide-slate-100">
            {found.map((f) => (
              <div key={`${f.holder}${f.key}${f.day}`} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{inst(f.key)?.name}</div>
                  <div className="text-xs text-slate-500">{holderName(f.holder)}, {inrx(f.amount)} on day {f.day}, last {fmtDate(f.last)}</div>
                </div>
                <Btn small disabled={busy} onClick={() => act(() => store.insert('sips', [{ holder_id: f.holder, instrument_id: f.key, amount: f.amount, day: f.day, start_date: f.last, active: true, last_run_date: f.last }]), 'SIP started')}>
                  Start SIP
                </Btn>
              </div>
            ))}
          </div>
        </Card>
      )}

      {!sips.length && <Empty>No SIPs yet. Start one, or upload your Excel tracker and the app finds the running ones.</Empty>}
      {visibleHolders.map((h) => {
        const list = sips.filter((s) => s.holder_id === h.id)
        if (!list.length) return null
        return (
          <Card key={h.id} title={h.name} right={<span className="num text-sm text-slate-600">{inr(list.filter((s) => s.active).reduce((a, s) => a + s.amount, 0))} a month</span>}>
            <div className="divide-y divide-slate-100">
              {list.map((s) => {
                const i = inst(s.instrument_id)
                const wait = sipWaiting.filter((w) => w.sip_id === s.id)
                const lastBuy = db.txns.filter((t) => t.sip_id === s.id && t.type === 'BUY').reduce((m, t) => (t.date > m ? t.date : m), '') || s.last_run_date
                return (
                  <div key={s.id} className="py-3 first:pt-0 last:pb-0">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-sm font-medium">{i?.name ?? '?'}</div>
                        <div className="mt-0.5 text-sm text-slate-600">
                          <span className="num">{inrx(s.amount)}</span> on day {s.day}
                        </div>
                        <div className="text-xs text-slate-500">
                          Last {fmtDate(lastBuy)}. {s.active ? `Next ${fmtDate(next(s))}.` : ''}
                          {i && i.kind !== 'MF' && ` Whole units, ${inrx(s.charges ?? 0)} kept for charges.`}
                        </div>
                      </div>
                      <Badge tone={s.active ? 'green' : 'slate'}>{s.active ? 'Running' : 'Paused'}</Badge>
                    </div>
                    {wait.length > 0 && <div className="mt-1 text-xs text-amber-800">Waiting for the price of {wait.map((w) => fmtDate(w.due)).join(', ')}</div>}
                    {i && !i.keep && <div className="mt-1 text-xs text-amber-800">This fund is marked Exit.</div>}
                    {editing === s.id ? (
                      <Edit s={s} inst={i} busy={busy} onCancel={() => setEditing(null)} onSave={(p) => act(() => store.update('sips', s.id, p), 'SIP updated')} />
                    ) : (
                      <div className="mt-2 flex gap-2">
                        {can('add') && <Btn small variant="ghost" onClick={() => setEditing(s.id)}>Edit</Btn>}
                        {can('add') && (
                          <Btn small variant="ghost" disabled={busy} onClick={() => act(() => store.update('sips', s.id, { active: !s.active, ...(s.active ? {} : { last_run_date: d.today }) }), s.active ? 'SIP paused' : 'SIP resumed from the next date')}>
                            {s.active ? 'Pause' : 'Resume'}
                          </Btn>
                        )}
                        {can('delete') && (
                          <Btn small variant="ghost" className="text-rose-700" disabled={busy} onClick={() => confirm('Stop this SIP for good? Past instalments stay.') && act(() => store.remove('sips', s.id), 'SIP stopped')}>
                            Stop
                          </Btn>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </Card>
        )
      })}
    </Page>
  )
}

function Edit({ s, inst, busy, onSave, onCancel }: { s: Sip; inst?: Instrument; busy: boolean; onSave: (p: Partial<Sip>) => void; onCancel: () => void }) {
  const [amount, setAmount] = useState<number | null>(s.amount)
  const [day, setDay] = useState<number | null>(s.day)
  const [charges, setCharges] = useState<number | null>(s.charges ?? 0)
  return (
    <div className="mt-3 rounded-md bg-slate-50 p-3">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Field label="Monthly amount (₹)"><NumInput value={amount} onChange={setAmount} /></Field>
        <Field label="Day of month (1 to 31)"><NumInput int min={1} max={31} value={day} onChange={setDay} /></Field>
        {inst && inst.kind !== 'MF' && <Field label="Keep for charges (₹)"><NumInput value={charges} onChange={setCharges} /></Field>}
      </div>
      <div className="mt-3 flex gap-2">
        <Btn small disabled={busy || !amount || !day} onClick={() => onSave({ amount: amount!, day: Math.min(31, Math.max(1, day!)), charges: charges ?? 0 })}>Save</Btn>
        <Btn small variant="ghost" onClick={onCancel}>Cancel</Btn>
      </div>
    </div>
  )
}

/** Explains why an instalment is waiting, using the nightly job's own status. */
function Waiting() {
  const { sipWaiting, store, d } = useApp()
  const [at, setAt] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    store.getSetting<{ at: string }>('nightly_status').then((x) => setAt(x?.at ?? null))
  }, [store])
  const recent = sipWaiting.every((w) => daysBetween(w.due, d.today) <= 1)
  const stopped = store.mode === 'live' && at !== undefined && (at === null || Date.now() - Date.parse(at) > 36 * 3600e3)
  return (
    <Note tone={stopped ? 'red' : 'amber'}>
      <b>{sipWaiting.length} {sipWaiting.length === 1 ? 'instalment is' : 'instalments are'} waiting for a price.</b>{' '}
      {stopped
        ? `The nightly update ${at ? `last ran on ${new Date(at).toLocaleString('en-IN')}` : 'has never run'}, so prices are not coming in. On GitHub, open Actions, choose "Nightly prices & SIPs" and press Run workflow. If it shows a red cross, check that SUPABASE_URL and SUPABASE_SERVICE_KEY belong to the present Supabase project.`
        : store.mode === 'demo'
          ? 'Demo mode has no nightly price update. In the family app these are added automatically.'
          : recent
            ? 'It will be added after tonight\'s update.'
            : 'The nightly update downloads the prices of the missed dates and adds them.'}
    </Note>
  )
}
