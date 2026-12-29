import { useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useApp } from '../../app/state'
import { Badge, Btn, Card, FilePick, inrx, Note, Page, units } from '../../app/ui'
import { fmtDate } from '../../core/dates'
import { newSipsOnly } from '../../core/detect'
import { reconcile, type BookTxn, type SheetTxn } from '../../core/reconcile'
import { priceKey, type Holder, type Instrument, type Txn } from '../../core/types'
import { download, XLSX_TYPE } from '../../app/download'
import type { Asset } from '../../core/assets'
import type { ImportPlan } from '../../data/importExcel'
import type { WealthPlan } from '../../data/wealthSheets'
import { useExport } from './useExport'
import { errText } from '../../data/store'

const REL: Record<string, string> = { tarun: 'self', anu: 'wife', anushree: 'wife', papa: 'father', maa: 'mother' }
const ORDER = ['tarun', 'anu', 'papa', 'maa']
const lc = (s: string) => s.trim().toLowerCase()

type Row = SheetTxn & { src: ImportPlan['txns'][number] }

function List({ rows, name, holder }: { rows: { key: string; date: string; units: number | null; price: number | null; amount: number | null; type: string; holder: string }[]; name: (k: string) => string; holder: (h: string) => string }) {
  const [all, setAll] = useState(false)
  const sorted = useMemo(() => [...rows].sort((a, b) => b.date.localeCompare(a.date)), [rows])
  return (
    <div className="mt-2 text-sm">
      <div className="divide-y divide-slate-100">
        {sorted.slice(0, all ? 500 : 5).map((t, i) => (
          <div key={i} className="flex items-baseline justify-between gap-3 py-1.5">
            <div className="min-w-0">
              <div className="truncate">{name(t.key)}</div>
              <div className="text-xs text-slate-500">
                {fmtDate(t.date)}, {holder(t.holder)}, {t.type === 'BUY' ? 'bought' : 'sold'} {t.units != null ? units(t.units) : '?'} @ {t.price ?? '?'}
              </div>
            </div>
            <span className="num">{inrx(t.amount)}</span>
          </div>
        ))}
      </div>
      {rows.length > 5 && (
        <button className="mt-1 text-sm font-medium text-teal-700" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${rows.length}`}
        </button>
      )}
    </div>
  )
}

const EMPTY: ImportPlan = { holders: [], instruments: [], txns: [], prices: [], sips: [], schemes: [], warnings: [], asOf: '' }

export default function Import() {
  const { db, d, store, reload, can } = useApp()
  const exportBook = useExport()
  const [wealth, setWealth] = useState<WealthPlan | null>(null)
  const [invest, setInvest] = useState(true)
  const [plan, setPlan] = useState<ImportPlan | null>(null)
  const [fileName, setFileName] = useState('')
  const [sipOff, setSipOff] = useState<Record<string, boolean>>({})
  const [withSold, setWithSold] = useState(true)
  const [fix, setFix] = useState(true)
  const [dropDup, setDropDup] = useState(false)
  const [dropMissing, setDropMissing] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [done, setDone] = useState<{ added: number; fixed: number; removed: number; sips: number; wealth: number } | null>(null)
  const running = useRef(false)

  // What does the sheet have that the app doesn't?
  const diff = useMemo(() => {
    if (!plan) return null
    const hName = new Map(db.holders.map((h) => [h.id, lc(h.name)]))
    const iKey = new Map(db.instruments.map((i) => [i.id, priceKey(i)]))
    const book = db.txns.map((t) => ({ ...t, holder: hName.get(t.holder_id) ?? t.holder_id, key: iKey.get(t.instrument_id) ?? t.instrument_id })) as BookTxn[]
    const sheet: Row[] = plan.txns.map((t) => ({ holder: lc(t.holder), key: t.instKey, altKey: t.altKey, date: t.date, type: t.type, units: t.units, price: t.price, amount: t.amount, src: t }))
    const r = reconcile(sheet, book)
    const sips = newSipsOnly(
      plan.sips.map((s) => ({ ...s, holder: lc(s.holder), key: s.instKey, kind: plan.instruments.find((i) => priceKey(i) === s.instKey)!.kind })),
      db.sips.map((s) => ({ amount: s.amount, day: s.day, holder: hName.get(s.holder_id) ?? '', key: iKey.get(s.instrument_id) ?? '' })),
    ).map((s) => ({ ...s, id: `${s.holder}|${s.key}|${s.day}|${s.amount}`, name: plan.instruments.find((i) => priceKey(i) === s.key)?.name ?? s.key }))
    return { ...r, sips }
  }, [plan, db])

  if (!can('settings')) return <Page title="Excel" back>Only the admin can upload the tracker.</Page>

  const onFile = async (f: File) => {
    setErr(null)
    setPlan(null)
    setWealth(null)
    setDone(null)
    setDropDup(false)
    setDropMissing(false)
    setFileName(f.name)
    setBusy('Reading the workbook…')
    try {
      if (/\.json$/i.test(f.name)) throw new Error('That is a backup file. Use More, then Backup & restore.')
      const buf = await f.arrayBuffer().catch(() => {
        throw new Error('The phone could not open this file. If it is in Google Drive, download it to the phone first, then choose the downloaded copy.')
      })
      if (!buf.byteLength) throw new Error('This file is empty. Download it again and retry.')
      const [{ hasInvestments, openWorkbook, parseWorkbook }, { parseWealth }] = await Promise.all([import('../../data/importExcel'), import('../../data/wealthSheets')])
      await new Promise((r) => setTimeout(r, 30)) // let the "Reading" message show
      const wb = openWorkbook(buf)
      const w = parseWealth(wb, db.assets, db.holders, d.today)
      const p = parseWorkbook(wb)
      if (!p.txns.length && !w.found)
        throw new Error(`No entries found in this file, so nothing was changed. Choose your Finances workbook, or a file downloaded from this page.${p.warnings.length > 1 ? ` Details: ${p.warnings.slice(1, 4).join('; ')}.` : ''}`)
      setInvest(p.txns.length > 0)
      setPlan(p.txns.length ? p : { ...EMPTY, warnings: hasInvestments(wb) ? p.warnings.filter((x) => /skipped|No AMFI/.test(x)) : [] })
      setWealth(w)
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(null)
    }
  }

  const get = async (what: 'all' | 'blank') => {
    setErr(null)
    setBusy('Making the Excel file…')
    try {
      const buf = await exportBook(what)
      download(new Blob([buf], { type: XLSX_TYPE }), what === 'all' ? `Parivar-Wealth-tracker-${d.today}.xlsx` : 'Parivar-Wealth-fill-in.xlsx')
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(null)
    }
  }

  const adds = diff ? diff.add.filter((t) => withSold || t.src.note !== 'from sold sheet') : []
  const pickSips = diff ? diff.sips.filter((s) => !(sipOff[s.id] ?? !s.key.startsWith('MF:'))) : []
  const fixes = diff && fix ? diff.update : []
  const removals = diff ? [...(dropDup ? diff.duplicates : []), ...(dropMissing ? diff.missing : [])] : []
  const wAdd = wealth?.add ?? []
  const wUpd = wealth?.update ?? []
  const people = [...new Map([...adds.map((t) => t.src.holder), ...[...wAdd, ...wUpd].map((x) => x.member).filter((m): m is string => !!m)].map((n) => [lc(n), n])).values()].filter((n) => !db.holders.some((h) => lc(h.name) === lc(n)))
  const nothing = !wAdd.length && !wUpd.length && !adds.length && !pickSips.length && !fixes.length && !removals.length

  const apply = async () => {
    if (!plan || !diff || running.current) return
    if (removals.length && !confirm(`Remove ${removals.length} entries from the app?`)) return
    running.current = true
    setErr(null)
    let stage = ''
    const step = (m: string) => setBusy((stage = m))
    try {
      step('Family members…')
      const hid = new Map<string, string>()
      const count = (id: string) => db.txns.filter((t) => t.holder_id === id).length
      // if a name exists twice, use the one that holds the entries
      for (const h of [...db.holders].sort((a, b) => count(a.id) - count(b.id))) hid.set(lc(h.name), h.id)
      const newH = people
      if (newH.length) {
        const rows = await store.insert<Holder>('holders', newH.map((n) => ({ name: n, relation: REL[lc(n)] ?? null, other_income: 0, sort: ORDER.includes(lc(n)) ? ORDER.indexOf(lc(n)) : 9 })))
        rows.forEach((r) => hid.set(lc(r.name), r.id))
      }
      step('Funds and stocks…')
      const iid = new Map(db.instruments.map((i) => [priceKey(i), i.id]))
      const used = new Set([...adds.map((t) => t.key), ...pickSips.map((s) => s.key)])
      const newI = plan.instruments.filter((i) => used.has(priceKey(i)) && !iid.has(priceKey(i)))
      if (newI.length) (await store.insert<Instrument>('instruments', newI)).forEach((r) => iid.set(priceKey(r), r.id))
      step('Prices…')
      const known = new Set(iid.keys())
      await store.addPrices(plan.prices.filter((p) => known.has(p.key)), true)
      if (plan.schemes.length && store.seedSchemes) await store.seedSchemes(plan.schemes)
      step(`${adds.length} new entries…`)
      if (adds.length)
        await store.insert(
          'txns',
          adds.map(({ holder, key, src }) => ({ holder_id: hid.get(holder)!, instrument_id: iid.get(key)!, date: src.date, type: src.type, units: src.units, price: src.price, amount: src.amount, status: 'done', source: 'import', note: src.note ?? null })),
        )
      if (fixes.length) step(`Correcting ${fixes.length} entries…`)
      for (const u of fixes) await store.update('txns', u.row.id, u.patch as Partial<Txn>)
      if (removals.length) {
        step(`Removing ${removals.length} entries…`)
        await store.removeMany('txns', removals.map((t) => t.id))
      }
      const who = (m: string | null) => (m ? hid.get(lc(m))! : null)
      if (wAdd.length) {
        step(`${wAdd.length} wealth items…`)
        await store.insert<Asset>('assets', wAdd.map((x) => ({ ...x.row, holder_id: who(x.member), updated_at: new Date().toISOString() })))
      }
      for (const [i, u] of wUpd.entries()) {
        step(`Updating wealth ${i + 1} of ${wUpd.length}…`)
        await store.update('assets', u.asset.id, { ...u.patch, ...(u.member !== undefined ? { holder_id: who(u.member) } : {}), updated_at: new Date().toISOString() })
      }
      step('SIPs…')
      if (pickSips.length)
        await store.insert('sips', pickSips.map((s) => ({ holder_id: hid.get(s.holder)!, instrument_id: iid.get(s.key)!, amount: s.amount, day: s.day, start_date: s.last, active: true, last_run_date: s.last })))
      const result = { added: adds.length, fixed: fixes.length, removed: removals.length, sips: pickSips.length, wealth: wAdd.length + wUpd.length }
      await reload()
      setPlan(null)
      setWealth(null)
      setDone(result)
      window.scrollTo(0, 0)
    } catch (e) {
      setErr(`Stopped at "${stage.replace('…', '')}": ${errText(e)}. Entries saved before this point are kept. It is safe to upload the same file again; nothing will be doubled.`)
      setPlan(null)
      await reload()
    } finally {
      running.current = false
      setBusy(null)
    }
  }

  const name = (k: string) => plan?.instruments.find((i) => priceKey(i) === k)?.name ?? db.instruments.find((i) => priceKey(i) === k)?.name ?? k
  const holder = (h: string) => plan?.holders.find((x) => lc(x) === h) ?? db.holders.find((x) => lc(x.name) === h)?.name ?? h

  return (
    <Page title="Excel" back>
      {done && (
        <Card title="Tracker updated">
          <p className="text-sm">
            {done.added} new investment {done.added === 1 ? 'entry' : 'entries'} added
            {done.wealth ? `, ${done.wealth} wealth ${done.wealth === 1 ? 'item' : 'items'} saved` : ''}
            {done.fixed ? `, ${done.fixed} corrected` : ''}
            {done.removed ? `, ${done.removed} removed` : ''}
            {done.sips ? `, ${done.sips} ${done.sips === 1 ? 'SIP' : 'SIPs'} started` : ''}.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Link to="/"><Btn>Go to Home</Btn></Link>
            <Link to="/more/backup"><Btn variant="ghost">Take a backup</Btn></Link>
          </div>
          {done.added > 0 && (
            <p className="mt-3 text-sm text-slate-600">
              For accurate tax tips, check yearly income under <Link className="text-teal-700 underline" to="/more/family">Family members</Link> and mark funds you want to leave under{' '}
              <Link className="text-teal-700 underline" to="/more/funds">Funds & stocks</Link>.
            </p>
          )}
        </Card>
      )}
      <Card title="Download">
        <p className="mb-3 text-sm text-slate-600">
          <b className="font-medium">Everything in Excel</b> has all investments plus a sheet for each kind of wealth: FDs, gold, property, loans and the rest. You can edit that same file and upload it below.
        </p>
        <div className="flex flex-wrap gap-2">
          <Btn disabled={!!busy} onClick={() => get('all')}>Export everything</Btn>
          <Btn variant="ghost" disabled={!!busy} onClick={() => get('blank')}>Blank wealth sheet to fill</Btn>
        </div>
      </Card>
      <Card title="Upload">
        <p className="mb-3 text-sm text-slate-600">
          Your Finances workbook, the exported file, or the filled wealth sheet. Only new and changed rows are saved, and you see them first. Nothing already in the app is erased by a blank cell or a missing row.
        </p>
        <FilePick accept=".xlsx,.xls,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel" onFile={onFile} disabled={!!busy} label={plan ? 'Choose another file' : 'Choose Excel file'} name={fileName} />
        {busy && !plan && <p className="mt-3 text-sm text-slate-600">{busy}</p>}
        {err && <Note tone="red" className="mt-3">{err}</Note>}
      </Card>

      {plan && diff && (
        <>
          {people.length > 0 && (
            <Note>
              <b>New family {people.length === 1 ? 'member' : 'members'}: {people.join(', ')}.</b> If this is a spelling mistake, correct the name in the sheet and upload again.
            </Note>
          )}
          {wealth?.found && <WealthCard w={wealth} />}
          {invest && <Card title="Investments: what will change">
            <div className="grid grid-cols-3 gap-3 text-center">
              {[
                [adds.length, 'new'],
                [diff.update.length, 'corrected'],
                [diff.same, 'already here'],
              ].map(([n, l]) => (
                <div key={l} className="rounded-md bg-slate-50 py-2.5">
                  <div className="num text-xl font-semibold">{n}</div>
                  <div className="text-xs text-slate-600">{l}</div>
                </div>
              ))}
            </div>
            <p className="mt-3 text-xs text-slate-500">
              {plan.holders.join(', ')}. {plan.instruments.length} funds and stocks. Prices as of {fmtDate(plan.asOf)}.
            </p>
            {adds.length > 0 && <List rows={adds} name={name} holder={holder} />}
            {diff.add.some((t) => t.src.note === 'from sold sheet') && (
              <label className="mt-3 flex items-center gap-2 text-sm">
                <input type="checkbox" checked={withSold} onChange={(e) => setWithSold(e.target.checked)} /> Include sold history (for past years' profit)
              </label>
            )}
          </Card>}

          {diff.update.length > 0 && (
            <Card title={`${diff.update.length} entries differ slightly from the sheet`}>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5" checked={fix} onChange={(e) => setFix(e.target.checked)} />
                <span>Use the sheet's date, units and amount for these. Usually a SIP the app added itself, now with the actual figures.</span>
              </label>
              <List rows={diff.update.map((u) => u.sheet)} name={name} holder={holder} />
            </Card>
          )}

          {diff.duplicates.length > 0 && (
            <Card title={<span className="flex items-center gap-2">{diff.duplicates.length} duplicate entries found <Badge tone="amber">from earlier uploads</Badge></span>}>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5" checked={dropDup} onChange={(e) => setDropDup(e.target.checked)} />
                <span>Remove the extra copies. The sheet has each of these only once.</span>
              </label>
              <List rows={diff.duplicates} name={name} holder={holder} />
            </Card>
          )}

          {diff.missing.length > 0 && (
            <Card title={`${diff.missing.length} earlier entries are no longer in the sheet`}>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5" checked={dropMissing} onChange={(e) => setDropMissing(e.target.checked)} />
                <span>Remove them from the app too. Leave this off if you started a new workbook.</span>
              </label>
              <List rows={diff.missing} name={name} holder={holder} />
            </Card>
          )}

          {diff.sips.length > 0 && (
            <Card title="Running SIPs found in the sheet">
              <p className="mb-2 text-sm text-slate-600">Tick the real ones. The app then adds every instalment by itself. SIPs already set up are not listed.</p>
              <div className="space-y-2">
                {diff.sips.map((s) => (
                  <label key={s.id} className="flex items-start gap-2 text-sm">
                    <input type="checkbox" className="mt-0.5" checked={!(sipOff[s.id] ?? !s.key.startsWith('MF:'))} onChange={(e) => setSipOff({ ...sipOff, [s.id]: !e.target.checked })} />
                    <span>
                      {s.name}
                      <span className="block text-xs text-slate-500">
                        {holder(s.holder)}, {inrx(s.amount)} on day {s.day}, last {fmtDate(s.last)}
                      </span>
                      {!s.key.startsWith('MF:') && <Badge tone="amber">Stock/ETF: tick only if it's a real SIP</Badge>}
                    </span>
                  </label>
                ))}
              </div>
            </Card>
          )}

          {wealth && wealth.problems.length > 0 && <Problems list={wealth.problems} />}
          {plan.warnings.length > 0 && (
            <Note>
              <b>{plan.warnings.length} things to check in the sheet</b>
              <ul className="mt-1 max-h-48 list-disc space-y-0.5 overflow-auto pl-5">
                {plan.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </Note>
          )}

          {nothing ? (
            <Note tone="green">The app already matches this sheet. Nothing to update.</Note>
          ) : (
            <Btn className="w-full" disabled={!!busy} onClick={apply}>
              {busy ?? `Update tracker${adds.length + wAdd.length + wUpd.length ? ` (${adds.length + wAdd.length} new${wUpd.length ? `, ${wUpd.length} changed` : ''})` : ''}`}
            </Btn>
          )}
        </>
      )}
    </Page>
  )
}

function Problems({ list }: { list: string[] }) {
  return (
    <Note>
      <b>{list.length} {list.length === 1 ? 'thing' : 'things'} to check in the wealth sheets</b>
      <ul className="mt-1 max-h-48 list-disc space-y-0.5 overflow-auto pl-5">
        {list.map((w, i) => (
          <li key={i}>{w}</li>
        ))}
      </ul>
    </Note>
  )
}

function WealthCard({ w }: { w: WealthPlan }) {
  return (
    <Card title="Wealth: what will change">
      <div className="grid grid-cols-3 gap-3 text-center">
        {[
          [w.add.length, 'new'],
          [w.update.length, 'changed'],
          [w.same, 'already here'],
        ].map(([n, l]) => (
          <div key={l} className="rounded-md bg-slate-50 py-2.5">
            <div className="num text-xl font-semibold">{n}</div>
            <div className="text-xs text-slate-600">{l}</div>
          </div>
        ))}
      </div>
      <div className="mt-2 max-h-96 divide-y divide-slate-100 overflow-auto text-sm">
        {w.add.map((x, i) => (
          <div key={'a' + i} className="py-2">
            <div className="font-medium">{x.row.name}</div>
            <div className="text-xs text-slate-500">New in {x.sheet}, {x.member ?? 'Family / joint'}</div>
          </div>
        ))}
        {w.update.map((x) => (
          <div key={x.asset.id} className="py-2">
            <div className="font-medium">{x.asset.name}</div>
            <ul className="text-xs text-slate-600">
              {x.changes.map((c, i) => (
                <li key={i}>{c}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Card>
  )
}
