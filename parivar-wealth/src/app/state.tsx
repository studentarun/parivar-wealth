import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { buildAdvice, whereToInvest, type Advice } from '../core/advice'
import { fyOf, todayIST } from '../core/dates'
import { buildPositions, type Position } from '../core/lots'
import { PriceBook } from '../core/prices'
import { DEFAULT_RULES } from '../core/rules'
import { fillPending, openInstalments, runSips, type SipRun } from '../core/sip'
import { personYears, type PersonYear } from '../core/tax'
import { priceKey, type AppUser, type DBState, type Holder } from '../core/types'
import { valueAsset, type Asset, type Valuation } from '../core/assets'
import { valueHoldings, type Holding } from '../core/valuation'
import { errText, type Store } from '../data/store'

export interface Derived {
  today: string
  fy: number
  book: PriceBook
  positions: Position[]
  holdings: Holding[]
  years: PersonYear[]
  advice: Advice[]
  where: ReturnType<typeof whereToInvest>
  pricesAsOf: string | null
  assets: { a: Asset; v: Valuation }[]
}

interface Ctx {
  store: Store
  me: AppUser
  db: DBState
  d: Derived
  loading: boolean
  error: string | null
  /** SIP instalments that are due but still waiting for a price */
  sipWaiting: SipRun['waiting']
  reload: () => Promise<void>
  holderName: (id: string) => string
  visibleHolders: Holder[]
  can: (p: 'add' | 'withdraw' | 'delete' | 'settings') => boolean
  toast: (msg: string) => void
}

const C = createContext<Ctx | null>(null)
export const useApp = () => {
  const c = useContext(C)
  if (!c) throw new Error('no app context')
  return c
}

const EMPTY: DBState = { holders: [], instruments: [], txns: [], sips: [], prices: [], rules: DEFAULT_RULES, assets: [], metal: null }

export function derive(db: DBState, today = todayIST()): Derived {
  const book = new PriceBook(db.prices)
  const positions = buildPositions(db.txns, db.instruments, db.rules)
  const holdings = valueHoldings(positions, book, today, db.rules)
  const fy = fyOf(today)
  const years = personYears(positions, db.holders, fy, db.rules)
  const advice = buildAdvice({ holdings, holders: db.holders, years, sips: db.sips, txns: db.txns, rules: db.rules, today })
  const where = whereToInvest(years, holdings, db.rules)
  const pricesAsOf = holdings.map((h) => h.priceDate).filter(Boolean).sort().pop() ?? null
  const assets = db.assets.filter((a) => a.active).map((a) => ({ a, v: valueAsset(a, today, db.metal) }))
  return { today, fy, book, positions, holdings, years, advice, where, pricesAsOf, assets }
}

/**
 * Add due SIP instalments whose price is already in the database. The nightly job does this too;
 * running it here means a missed night never leaves a SIP behind. Fixed ids make it safe for both.
 */
async function catchUpSips(store: Store, s: DBState, today: string): Promise<{ added: number; waiting: SipRun['waiting'] }> {
  const open = openInstalments(s.sips, s.instruments, s.txns, today)
  if (!open.length) return { added: 0, waiting: [] }
  const from = new Map<string, string>()
  for (const o of open) if (!o.have) {
    const k = priceKey(o.inst)
    if (!from.has(k) || o.due < from.get(k)!) from.set(k, o.due)
  }
  const points = (await Promise.all([...from].map(([k, d]) => store.pricesFrom(k, d)))).flat()
  const run = runSips(s.sips, s.instruments, new PriceBook([...s.prices, ...points]), today, s.rules, s.txns, { strict: store.mode === 'live' })
  if (run.newTxns.length) await store.upsert('txns', run.newTxns, true)
  for (const u of run.sipUpdates) await store.update('sips', u.id, { last_run_date: u.last_run_date })
  return { added: run.newTxns.length + run.sipUpdates.length, waiting: run.waiting }
}

export function AppProvider({ store, me, children }: { store: Store; me: AppUser; children: ReactNode }) {
  const [db, setDb] = useState<DBState>(EMPTY)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [sipWaiting, setWaiting] = useState<SipRun['waiting']>([])
  const mayAdd = me.role === 'admin' || (me.role === 'member' && me.perms.add)

  const reload = useCallback(async () => {
    try {
      setError(null)
      let s = await store.loadAll()
      const today = todayIST()
      if (mayAdd) {
        try {
          const r = await catchUpSips(store, s, today)
          setWaiting(r.waiting)
          if (r.added) s = await store.loadAll()
        } catch (e) {
          console.warn('SIP catch-up will be done by the nightly job instead:', errText(e))
        }
      }
      if (store.mode === 'demo') {
        // In demo mode the browser also fills waiting orders (the nightly job's work).
        const fills = fillPending(s.txns, s.instruments, new PriceBook(s.prices), today, s.rules)
        for (const f of fills) await store.update('txns', f.id, f.patch)
        if (fills.length) s = await store.loadAll()
      }
      setDb(s)
    } catch (e) {
      setError(errText(e))
    } finally {
      setLoading(false)
    }
  }, [store, mayAdd])

  useEffect(() => {
    reload()
  }, [reload])

  const d = useMemo(() => derive(db), [db])
  const toast = useCallback((m: string) => {
    setMsg(m)
    setTimeout(() => setMsg(null), 3500)
  }, [])

  const value: Ctx = {
    store,
    me,
    db,
    d,
    loading,
    error,
    sipWaiting,
    reload,
    toast,
    holderName: (id) => db.holders.find((h) => h.id === id)?.name ?? '—',
    visibleHolders: me.role === 'admin' || !me.perms.holders.length ? db.holders : db.holders.filter((h) => me.perms.holders.includes(h.id)),
    can: (p) => me.role === 'admin' || (me.role === 'member' && !!me.perms[p]),
  }
  return (
    <C.Provider value={value}>
      {children}
      {msg && (
        <div className="fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded-lg bg-slate-900 px-4 py-2 text-sm text-white shadow-lg md:bottom-6">{msg}</div>
      )}
    </C.Provider>
  )
}
