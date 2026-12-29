import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { HashRouter, Link, NavLink, Route, Routes } from 'react-router-dom'
import type { Session, SupabaseClient } from '@supabase/supabase-js'
import { I, Icon } from './app/icons'
import { AppProvider, useApp } from './app/state'
import { Btn, Card, Field } from './app/ui'
import { DemoStore } from './data/demo'
import { LiveStore, makeClient } from './data/live'
import type { AppUser } from './core/types'
import Home from './pages/Home'
import Holdings from './pages/Holdings'
import HoldingDetail from './pages/HoldingDetail'
import Invest from './pages/Invest'
import Withdraw from './pages/Withdraw'
import Sips from './pages/Sips'
import Tax from './pages/Tax'
import More from './pages/More'
import Family from './pages/settings/Family'
import Funds from './pages/settings/Funds'
import Rules from './pages/settings/Rules'
import Users from './pages/settings/Users'
import Import from './pages/settings/Import'
import Backup from './pages/settings/Backup'
import { errText } from './data/store'
import Activity from './pages/settings/Activity'
import History from './pages/History'
import Plan from './pages/Plan'
const Trends = lazy(() => import('./pages/Trends'))
const Fire = lazy(() => import('./pages/Fire'))
import Wealth from './pages/wealth/Wealth'
import AssetEdit from './pages/wealth/AssetEdit'
import AssetDetail from './pages/wealth/AssetDetail'
import Metals from './pages/settings/Metals'

const ENV_URL = import.meta.env.VITE_SUPABASE_URL as string | undefined
const ENV_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

function readConfig(): { url: string; key: string } | null {
  if (ENV_URL && ENV_KEY) return { url: ENV_URL, key: ENV_KEY }
  try {
    const c = JSON.parse(localStorage.getItem('pw-config') || 'null')
    return c?.url && c?.key ? c : null
  } catch {
    return null
  }
}
const getMode = () => {
  try {
    return localStorage.getItem('pw-mode')
  } catch {
    return null
  }
}
const setMode = (m: string | null) => {
  try {
    if (m) localStorage.setItem('pw-mode', m)
    else localStorage.removeItem('pw-mode')
  } catch {
    /* ignore */
  }
}

export default function App() {
  const [demo, setDemo] = useState(() => new URLSearchParams(location.search).has('demo') || getMode() === 'demo')
  const cfg = useMemo(readConfig, [])
  if (demo) return <DemoBoot onExit={() => (setMode(null), setDemo(false))} />
  if (!cfg) return <Welcome onDemo={() => (setMode('demo'), setDemo(true))} />
  return <LiveBoot url={cfg.url} anon={cfg.key} />
}

function DemoBoot({ onExit }: { onExit: () => void }) {
  const store = useMemo(() => new DemoStore(), [])
  const [me, setMe] = useState<AppUser | null>(null)
  useEffect(() => {
    store.currentUser().then(setMe)
  }, [store])
  if (!me) return null
  return (
    <AppProvider store={store} me={me}>
      <Shell banner={<DemoBanner onExit={onExit} />} />
    </AppProvider>
  )
}

function DemoBanner({ onExit }: { onExit: () => void }) {
  return (
    <div className="bg-amber-100 px-4 py-1.5 text-center text-xs text-amber-900">
      Demo mode: data stays only in this browser.{' '}
      {readConfig() && (
        <button className="underline" onClick={onExit}>
          Switch to family app
        </button>
      )}
    </div>
  )
}

function Welcome({ onDemo }: { onDemo: () => void }) {
  const [url, setUrl] = useState('')
  const [key, setKey] = useState('')
  return (
    <div className="mx-auto max-w-md space-y-4 p-6">
      <div className="pt-8 text-center">
        <img src="icon-192.png" alt="" className="mx-auto h-16 w-16 rounded-2xl" />
        <h1 className="mt-3 text-2xl font-semibold">Parivar Wealth</h1>
        <p className="text-sm text-slate-600">Your family's investments, tax planner and FIRE tracker.</p>
      </div>
      <Card title="Try it now">
        <p className="mb-3 text-sm text-slate-600">Load your Excel tracker and explore. Nothing leaves this browser.</p>
        <Btn onClick={onDemo} className="w-full">
          Open demo
        </Btn>
      </Card>
      <Card title="Connect the family database (one-time setup)">
        <div className="space-y-3">
          <Field label="Project URL">
            <input value={url} onChange={(e) => setUrl(e.target.value.trim())} placeholder="https://xxxx.supabase.co" />
          </Field>
          <Field label="Anon public key">
            <input value={key} onChange={(e) => setKey(e.target.value.trim())} placeholder="eyJ..." />
          </Field>
          <Btn
            variant="ghost"
            className="w-full"
            disabled={!url || !key}
            onClick={() => {
              localStorage.setItem('pw-config', JSON.stringify({ url, key }))
              location.reload()
            }}
          >
            Connect
          </Btn>
        </div>
      </Card>
    </div>
  )
}

function LiveBoot({ url, anon }: { url: string; anon: string }) {
  const sb = useMemo(() => makeClient(url, anon), [url, anon])
  const store = useMemo(() => new LiveStore(sb, { url, key: anon }), [sb, url, anon])
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const [me, setMe] = useState<AppUser | null>(null)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    sb.auth.getSession().then(({ data }) => setSession(data.session))
    const { data } = sb.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => data.subscription.unsubscribe()
  }, [sb])
  useEffect(() => {
    if (!session) return setMe(null)
    store.currentUser().then(setMe).catch((e) => setErr(errText(e)))
  }, [session, store])

  if (session === undefined) return <Splash />
  if (!session) return <Login sb={sb} />
  if (err) return <div className="p-6 text-rose-700">Could not load your account: {err}</div>
  if (!me) return <Splash />
  if (me.role === 'pending')
    return (
      <div className="mx-auto max-w-md space-y-4 p-6 pt-16 text-center">
        <h1 className="text-xl font-semibold">Waiting for approval</h1>
        <p className="text-sm text-slate-600">
          Hi {me.display_name}! Ask the family admin to open <b>More, then Family logins</b> and give you access.
        </p>
        <Btn variant="ghost" onClick={() => location.reload()}>
          Check again
        </Btn>{' '}
        <Btn variant="ghost" onClick={() => sb.auth.signOut()}>
          Sign out
        </Btn>
      </div>
    )
  return (
    <AppProvider store={store} me={me}>
      <Shell />
    </AppProvider>
  )
}

const Splash = () => <div className="p-10 text-center text-slate-500">Loading…</div>

function Login({ sb }: { sb: SupabaseClient }) {
  const [mode, setMode] = useState<'in' | 'up'>('in')
  const [email, setEmail] = useState('')
  const [pw, setPw] = useState('')
  const [name, setName] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true)
    setMsg(null)
    const r =
      mode === 'in'
        ? await sb.auth.signInWithPassword({ email, password: pw })
        : await sb.auth.signUp({ email, password: pw, options: { data: { name } } })
    setBusy(false)
    if (r.error) setMsg(r.error.message)
    else if (mode === 'up' && !r.data.session) setMsg('Account created. Check your email to confirm, then sign in.')
  }
  return (
    <div className="mx-auto max-w-sm space-y-4 p-6 pt-14">
      <div className="text-center">
        <img src="icon-192.png" alt="" className="mx-auto h-14 w-14 rounded-2xl" />
        <h1 className="mt-3 text-2xl font-semibold">Parivar Wealth</h1>
      </div>
      <Card>
        <div className="space-y-3">
          {mode === 'up' && (
            <Field label="Your name">
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
          )}
          <Field label="Email">
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value.trim())} autoComplete="email" />
          </Field>
          <Field label="Password" hint={mode === 'up' ? 'At least 6 characters' : undefined}>
            <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete={mode === 'in' ? 'current-password' : 'new-password'} />
          </Field>
          {msg && <p className="text-sm text-rose-700">{msg}</p>}
          <Btn className="w-full" disabled={busy || !email || pw.length < 6} onClick={go}>
            {mode === 'in' ? 'Sign in' : 'Create account'}
          </Btn>
          <button className="w-full text-center text-sm text-teal-700" onClick={() => setMode(mode === 'in' ? 'up' : 'in')}>
            {mode === 'in' ? 'New here? Create an account' : 'Have an account? Sign in'}
          </button>
        </div>
      </Card>
      <p className="text-center text-xs text-slate-500">
        <button className="underline" onClick={() => (localStorage.setItem('pw-mode', 'demo'), location.reload())}>
          Open demo instead
        </button>
      </p>
    </div>
  )
}

const NAV = [
  { to: '/', label: 'Home', icon: I.home },
  { to: '/holdings', label: 'Holdings', icon: I.holdings },
  { to: '/wealth', label: 'Wealth', icon: I.wealth },
  { to: '/invest', label: 'Invest', icon: I.plus },
  { to: '/tax', label: 'Tax tips', icon: I.shield },
  { to: '/more', label: 'More', icon: I.more },
]
/** extra links that fit only on a wide screen */
const SIDE = [
  { to: '/sips', label: 'SIPs', icon: I.repeat },
  { to: '/trends', label: 'Trends', icon: I.trend },
  { to: '/fire', label: 'FIRE plan', icon: I.target },
  { to: '/history', label: 'History', icon: I.history },
]

const Brand = () => (
  <span className="flex items-center gap-2.5 font-semibold text-white">
    <img src="favicon.svg" className="h-7 w-7" alt="" /> Parivar Wealth
  </span>
)

function Shell({ banner }: { banner?: React.ReactNode }) {
  const { loading, error, d, me } = useApp()
  const acts = d.advice.filter((a) => a.level === 'act' || a.level === 'warn').length
  return (
    <HashRouter>
      {banner}
      <header className="sticky top-0 z-30 flex h-13 items-center justify-between bg-ink px-4 md:hidden">
        <Link to="/"><Brand /></Link>
        <span className="text-sm text-slate-300">{me.display_name}</span>
      </header>
      <div className="flex">
        <nav aria-label="Main" className="sticky top-0 hidden h-screen w-56 shrink-0 flex-col gap-0.5 overflow-y-auto bg-ink p-3 md:flex">
          <Link to="/" className="mb-5 px-2 pt-3"><Brand /></Link>
          {[...NAV.slice(0, 5), ...SIDE, NAV[5]].map((n) => (
            <NavLink key={n.to} to={n.to} end={n.to === '/'} className={({ isActive }) => `flex items-center gap-3 rounded-md px-3 py-2 text-sm ${isActive ? 'bg-white/12 font-medium text-white' : 'text-slate-300 hover:bg-white/6 hover:text-white'}`}>
              <Icon d={n.icon} />
              {n.label}
              {n.to === '/tax' && acts > 0 && <span className="num ml-auto rounded bg-amber-400 px-1.5 text-xs font-medium text-amber-950">{acts}</span>}
            </NavLink>
          ))}
          <div className="mt-auto px-3 py-2 text-sm text-slate-400">{me.display_name}</div>
        </nav>
        <main className="min-h-screen min-w-0 flex-1 px-4 pb-24 pt-5 md:px-8 md:pb-10 md:pt-8">
          <div className="mx-auto max-w-4xl">
          {error && <div className="mb-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-800">Problem loading data: {error}</div>}
          {loading ? (
            <div className="p-10 text-center text-slate-500">Loading…</div>
          ) : (
            <Routes>
              <Route path="/" element={<Home />} />
              <Route path="/holdings" element={<Holdings />} />
              <Route path="/h/:holder/:inst" element={<HoldingDetail />} />
              <Route path="/invest" element={<Invest />} />
              <Route path="/plan" element={<Plan />} />
              <Route path="/fire" element={<Suspense fallback={<div className="p-8 text-center text-slate-500">Loading…</div>}><Fire /></Suspense>} />
              <Route path="/wealth" element={<Wealth />} />
              <Route path="/wealth/new" element={<AssetEdit />} />
              <Route path="/wealth/:id" element={<AssetDetail />} />
              <Route path="/wealth/:id/edit" element={<AssetEdit />} />
              <Route path="/more/metals" element={<Metals />} />
              <Route path="/trends" element={<Suspense fallback={<div className="p-8 text-center text-slate-500">Loading…</div>}><Trends /></Suspense>} />
              <Route path="/withdraw/:holder/:inst" element={<Withdraw />} />
              <Route path="/sips" element={<Sips />} />
              <Route path="/history" element={<History />} />
              <Route path="/tax" element={<Tax />} />
              <Route path="/more" element={<More />} />
              <Route path="/more/family" element={<Family />} />
              <Route path="/more/funds" element={<Funds />} />
              <Route path="/more/rules" element={<Rules />} />
              <Route path="/more/users" element={<Users />} />
              <Route path="/more/import" element={<Import />} />
              <Route path="/more/backup" element={<Backup />} />
              <Route path="/more/activity" element={<Activity />} />
            </Routes>
          )}
          </div>
        </main>
      </div>
      <nav className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-6 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] md:hidden">
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.to === '/'} className={({ isActive }) => `relative flex flex-col items-center gap-0.5 py-2 text-[11px] ${isActive ? 'font-medium text-teal-700' : 'text-slate-600'}`}>
            <Icon d={n.icon} />
            {n.label}
            {n.to === '/tax' && acts > 0 && <span className="absolute right-2 top-1 rounded bg-amber-400 px-1 text-[10px] font-medium text-amber-950">{acts}</span>}
          </NavLink>
        ))}
      </nav>
    </HashRouter>
  )
}

