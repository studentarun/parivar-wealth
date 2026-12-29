import { Link } from 'react-router-dom'
import { I, Icon } from '../app/icons'
import { useApp } from '../app/state'
import { Btn, Card, Gain, inr, Note, pct, ShareBar, Stat } from '../app/ui'
import { ASSET_TYPES } from '../core/assets'
import { fmtDate } from '../core/dates'
import { sumH, xirr } from '../core/valuation'
import { AdviceCard } from './Tax'
import { useNetWorth } from './wealth/Wealth'

const MIX = ['#63b7a8', '#e6b04a', '#86ace0', '#dd8f70', '#b7a3da', '#8fa3a8']

export default function Home() {
  const { d, db, visibleHolders, me, sipWaiting, can } = useApp()
  const nw = useNetWorth()
  const hs = d.holdings.filter((h) => visibleHolders.some((v) => v.id === h.pos.holder_id))
  if (!db.txns.length && !db.assets.length)
    return (
      <div className="space-y-4">
        <h1 className="text-[22px] font-semibold">Namaste, {me.display_name}</h1>
        <Card title="Start with your family's investments">
          <p className="text-sm text-slate-600">Upload the Excel tracker you already keep, restore a backup, or enter the first investment by hand.</p>
          <div className="mt-4 flex flex-wrap gap-2">
            {can('settings') && <Link to="/more/import"><Btn>Upload Excel tracker</Btn></Link>}
            {me.role === 'admin' && <Link to="/more/backup"><Btn variant="ghost">Restore a backup</Btn></Link>}
            <Link to="/invest"><Btn variant="ghost">Add an investment</Btn></Link>
          </div>
        </Card>
      </div>
    )
  const t = sumH(hs)
  const value = t.value
  const totalX = xirr([...t.flows, { date: d.today, amount: value }])
  const cats = new Map<string, number>()
  for (const h of hs) cats.set(h.category, (cats.get(h.category) ?? 0) + h.value)
  const catList = [...cats.entries()].sort((a, b) => b[1] - a[1])
  const sipMonthly = db.sips.filter((s) => s.active && visibleHolders.some((v) => v.id === s.holder_id)).reduce((s, x) => s + x.amount, 0)
  const top = d.advice.filter((a) => a.level !== 'good').slice(0, 3)
  const assetAlerts = d.assets.flatMap((x) => x.v.alerts.filter((al) => al.level === 'warn').map((al) => ({ id: x.a.id, name: x.a.name, text: al.text })))
  const ltReady = hs.reduce((s, h) => s + (h.pos.instrument.tax_class.startsWith('equity') ? Math.max(0, h.ltGain) : 0), 0)
  // what the family owns, biggest first; the tail is grouped
  const own = [['Funds and stocks', value] as [string, number], ...ASSET_TYPES.filter((a) => a.v !== 'loan' && a.v !== 'insurance').map((a) => [a.label, nw.byType.get(a.v) ?? 0] as [string, number])].filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1])
  const mix = own.length > 6 ? [...own.slice(0, 5), ['Everything else', own.slice(5).reduce((s, x) => s + x[1], 0)] as [string, number]] : own
  const gross = mix.reduce((s, x) => s + x[1], 0)

  return (
    <div className="space-y-4">
      <section className="rounded-xl bg-ink p-5 text-white md:p-7">
        <div className="flex items-start justify-between gap-3">
          <h1 className="text-sm text-slate-300">Family net worth</h1>
          <Link to="/wealth" className="text-sm font-medium text-teal-200 hover:text-white">See details</Link>
        </div>
        <div className="num mt-1 text-4xl font-semibold tracking-tight md:text-5xl">{inr(nw.net)}</div>
        <div className="mt-6 flex h-3 gap-0.5 overflow-hidden rounded-sm" role="img" aria-label={mix.map(([l, v]) => `${l} ${Math.round((v / gross) * 100)}%`).join(', ')}>
          {mix.map(([l, v], i) => (
            <div key={l} style={{ width: `${(v / gross) * 100}%`, background: MIX[i] }} />
          ))}
        </div>
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
          {mix.map(([l, v], i) => (
            <div key={l} className="flex gap-2">
              <span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-[2px]" style={{ background: MIX[i] }} />
              <div className="min-w-0">
                <dt className="truncate text-xs text-slate-300">{l}</dt>
                <dd className="num text-sm font-medium">{inr(v, true)}</dd>
              </div>
            </div>
          ))}
          {nw.loans < 0 && (
            <div className="flex gap-2">
              <span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-[2px] border border-slate-400" />
              <div>
                <dt className="text-xs text-slate-300">Loans owed</dt>
                <dd className="num text-sm font-medium">{inr(nw.loans, true)}</dd>
              </div>
            </div>
          )}
        </dl>
      </section>

      {sipWaiting.length > 0 && (
        <Note>
          {sipWaiting.length} SIP {sipWaiting.length === 1 ? 'instalment is' : 'instalments are'} waiting for a price. <Link className="font-medium underline" to="/sips">See SIPs</Link>
        </Note>
      )}

      {hs.length > 0 && (
        <Card title="Funds and stocks" right={<span className="text-xs text-slate-500">Prices as of {fmtDate(d.pricesAsOf)}</span>}>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Stat label="Value today" value={inr(value)} sub={<Gain v={t.gain} base={t.invested} />} />
            <Stat label="Money put in" value={inr(t.invested)} />
            <Stat label="Yearly return (XIRR)" value={pct(totalX)} sub={<Link to="/trends" className="font-medium text-teal-700">See trends</Link>} />
            <Stat label="Monthly SIPs" value={inr(sipMonthly)} sub={<Link to="/sips" className="font-medium text-teal-700">Manage SIPs</Link>} />
          </div>
        </Card>
      )}

      <nav aria-label="Quick actions" className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {(
          [
            ['/plan', I.plus, 'Invest new money', 'Get a tax-smart split', true],
            ['/more/import', I.upload, 'Update from Excel', 'Adds only new entries', can('settings')],
            ['/fire', I.target, 'FIRE plan', 'When can you retire?', true],
            ['/more/backup', I.backup, 'Backup', 'Save or restore a file', me.role === 'admin'],
          ] as const
        ).filter((x) => x[4]).map(([to, icon, label, sub]) => (
          <Link key={to} to={to} className="flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-3.5 hover:border-teal-700">
            <Icon d={icon} className="mt-0.5 h-5 w-5 shrink-0 text-teal-700" />
            <span className="min-w-0">
              <span className="block text-sm font-medium">{label}</span>
              <span className="block text-xs text-slate-500">{sub}</span>
            </span>
          </Link>
        ))}
      </nav>

      {hs.length > 0 && (
        <Card title="Family members">
          <div className="-mx-4 divide-y divide-slate-100 border-t border-slate-100 md:-mx-5">
            {visibleHolders.map((m) => {
              const mh = hs.filter((h) => h.pos.holder_id === m.id)
              const s = sumH(mh)
              return (
                <Link key={m.id} to={`/holdings?who=${m.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50 md:px-5">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{m.name}</span>
                    <span className="block text-xs text-slate-500">{mh.length} {mh.length === 1 ? 'holding' : 'holdings'}</span>
                  </span>
                  <span className="text-right">
                    <span className="num block font-medium">{inr(s.value)}</span>
                    <span className="block text-sm"><Gain v={s.gain} base={s.invested} short /></span>
                  </span>
                  <Icon d={I.chevron} className="h-4 w-4 text-slate-400" />
                </Link>
              )
            })}
          </div>
        </Card>
      )}

      {assetAlerts.length > 0 && (
        <Card title="Coming up">
          <div className="space-y-2 text-sm">
            {assetAlerts.map((al) => (
              <Link key={al.id + al.text} to={`/wealth/${al.id}`} className="flex items-start gap-2 hover:underline">
                <Icon d={I.clock} className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <span><b className="font-medium">{al.name}</b>: {al.text}</span>
              </Link>
            ))}
          </div>
        </Card>
      )}

      {top.length > 0 && (
        <Card title="Things to do" right={<Link to="/tax" className="text-sm font-medium text-teal-700">All tips</Link>}>
          <div className="space-y-2">
            {top.map((a) => (
              <AdviceCard key={a.id} a={a} compact />
            ))}
          </div>
        </Card>
      )}

      {hs.length > 0 && (
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <Card title="Where the money is">
            <div className="space-y-3">
              {catList.map(([c, v]) => (
                <div key={c}>
                  <div className="mb-1 flex justify-between text-sm">
                    <span>{c}</span>
                    <span className="num text-slate-600">
                      {inr(v, true)} <span className="inline-block w-10 text-right">{((v / value) * 100).toFixed(0)}%</span>
                    </span>
                  </div>
                  <ShareBar share={v / value} />
                </div>
              ))}
            </div>
          </Card>
          <Card title="Tax-free profit you can book this year">
            <p className="text-sm text-slate-600">
              Long-term equity profit already sitting in the family's holdings: <b className="num text-ink">{inr(ltReady)}</b>. Each person can book up to {inr(db.rules.ltcg_exemption)} of it every financial year without tax.
            </p>
            <Link to="/tax">
              <Btn variant="soft" small className="mt-3">See the plan</Btn>
            </Link>
          </Card>
        </div>
      )}
    </div>
  )
}
