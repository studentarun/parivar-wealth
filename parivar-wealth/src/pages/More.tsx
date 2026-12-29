import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { I, Icon } from '../app/icons'
import { useApp } from '../app/state'
import { Badge, Card, Page } from '../app/ui'

export default function More() {
  const { me, can, store } = useApp()
  const groups: [string, [string, string, string, string, boolean][]][] = [
    ['Your data', [
      ['/more/import', I.upload, 'Excel: export & update', 'Download everything, or upload investments and wealth', can('settings')],
      ['/more/backup', I.backup, 'Backup & restore', 'Entries, photos and files; automatic copy to Google Drive', me.role === 'admin'],
      ['/history', I.history, 'History', 'All entries and profit booked per year', true],
      ['/more/activity', I.list, 'Activity log', 'Who changed what, and when', me.role === 'admin'],
    ]],
    ['Plan', [
      ['/sips', I.repeat, 'SIPs', 'Edit, pause or stop monthly SIPs', true],
      ['/plan', I.plus, 'Invest new money', 'A few questions, then where to put it', can('add')],
      ['/fire', I.target, 'FIRE plan', 'Your number and when you can retire', true],
      ['/trends', I.trend, 'Trends', 'Value over time and SIP growth', true],
    ]],
    ['Settings', [
      ['/more/family', I.people, 'Family members', 'Names, yearly income and tax regime', true],
      ['/more/funds', I.holdings, 'Funds & stocks', 'Category, tax type, keep or exit', true],
      ['/more/metals', I.coin, 'Gold & silver rates', 'Used to value gold and silver', true],
      ['/more/rules', I.rules, 'Tax rules', 'Rates and limits; update after every Budget', true],
      ['/more/users', I.key, 'Family logins', 'Who can see, add, withdraw and delete', me.role === 'admin'],
    ]],
  ]
  return (
    <Page title="More">
      <Card>
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="font-medium">{me.display_name}</div>
            <div className="truncate text-sm text-slate-500">{me.email}</div>
          </div>
          <Badge tone={store.mode === 'demo' ? 'amber' : 'teal'}>{store.mode === 'demo' ? 'Demo' : me.role === 'admin' ? 'Admin' : 'Member'}</Badge>
        </div>
      </Card>
      {groups.map(([g, items]) => (
        <section key={g}>
          <h2 className="mb-2 text-[15px] font-semibold text-ink">{g}</h2>
          <div className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white">
            {items.filter((i) => i[4]).map(([to, icon, t, sub]) => (
              <Link key={to} to={to} className="flex items-center gap-3 p-3.5 hover:bg-slate-50">
                <Icon d={icon} className="h-5 w-5 shrink-0 text-teal-700" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{t}</span>
                  <span className="block text-xs text-slate-500">{sub}</span>
                </span>
                <Icon d={I.chevron} className="h-4 w-4 text-slate-400" />
              </Link>
            ))}
          </div>
        </section>
      ))}
      {store.mode === 'live' && <PriceStatus />}
      <Card title="Install on your phone">
        <p className="text-sm text-slate-600">Open this page in Chrome on Android, tap the three-dot menu, then <b>Add to Home screen</b> or <b>Install app</b>. It opens like a normal app.</p>
      </Card>
      <div className="flex gap-4 text-sm">
        {store.mode === 'live' && (
          <button className="text-rose-700" onClick={() => store.signOut().then(() => location.reload())}>
            Sign out
          </button>
        )}
        {store.mode === 'demo' && (
          <button
            className="text-rose-700"
            onClick={() => {
              if (confirm('Delete all demo data in this browser?')) store.reset!().then(() => location.reload())
            }}
          >
            Clear demo data
          </button>
        )}
      </div>
    </Page>
  )
}

function PriceStatus() {
  const { store } = useApp()
  const [st, setSt] = useState<{ ok: boolean; at: string; lines: string[] } | null>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    store.getSetting<{ ok: boolean; at: string; lines: string[] }>('nightly_status').then(setSt)
  }, [store])
  return (
    <Card title="Nightly price update" right={st && <Badge tone={st.ok ? 'green' : 'red'}>{st.ok ? 'OK' : 'Problem'}</Badge>}>
      {!st ? (
        <p className="text-sm text-slate-500">Hasn't run yet.</p>
      ) : (
        <>
          <p className="text-sm text-slate-600">Last run: {new Date(st.at).toLocaleString('en-IN')}</p>
          <button className="mt-1 text-xs text-teal-700" onClick={() => setOpen(!open)}>
            {open ? 'Hide' : 'Show'} details
          </button>
          {open && <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-2 text-[11px]">{st.lines.join('\n')}</pre>}
        </>
      )}
    </Card>
  )
}
