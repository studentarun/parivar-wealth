/**
 * Nightly job (GitHub Actions, free):
 *  1. AMFI NAVAll.txt  → all mutual fund NAVs (official source)   → amfi_schemes + prices
 *  2. AMFI NAV history → back-fill NAVs for any missed SIP / order dates
 *  3. NSE bhavcopy     → official end-of-day close for stocks/ETFs → nse_symbols + prices
 *  4. Auto-invest due SIP instalments and fill pending orders (same logic as the app)
 *
 * Env: SUPABASE_URL, SUPABASE_SERVICE_KEY (service role key — GitHub secret, never in the app)
 */
import { createClient } from '@supabase/supabase-js'
import { unzipSync, strFromU8 } from 'fflate'
import { addDays, todayIST } from '../src/core/dates'
import { parseBhav, parseIbja, parseNavAll, parseNavHistory } from './parsers'
import { PriceBook } from '../src/core/prices'
import { DEFAULT_RULES } from '../src/core/rules'
import { fillPending, noGap, openInstalments, runSips } from '../src/core/sip'
import { priceKey, type Instrument, type PricePoint, type Sip, type TaxRules, type Txn } from '../src/core/types'

const URL_ = process.env.SUPABASE_URL!
const KEY = process.env.SUPABASE_SERVICE_KEY!
if (!URL_ || !KEY) throw new Error('SUPABASE_URL / SUPABASE_SERVICE_KEY missing')
const sb = createClient(URL_, KEY, { auth: { persistSession: false } })
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36', Accept: '*/*' }
const today = todayIST()
const lines: string[] = []
let problem = false
let waiting = 0
const log = (...a: unknown[]) => {
  const l = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')
  lines.push(l)
  console.log(new Date().toISOString().slice(11, 19), l)
}
async function saveStatus(ok: boolean) {
  // Shown in the app under More → Price updates
  await sb.from('settings').upsert({ key: 'nightly_status', value: { ok, at: new Date().toISOString(), today, waiting, lines: lines.slice(-60) } })
}

async function all<T>(table: string, select = '*', filter?: (q: any) => any): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += 1000) {
    let q = sb.from(table).select(select)
    if (filter) q = filter(q)
    const { data, error } = await (table === 'prices' ? q.order('key').order('date') : q.order('id')).range(from, from + 999)
    if (error) throw error
    out.push(...(data as T[]))
    if (!data || data.length < 1000) break
  }
  return out
}
async function upsert(table: string, rows: object[], onConflict?: string) {
  const keyOf = (r: any) => (onConflict === 'key,date' ? `${r.key}|${r.date}` : (r.code ?? r.symbol ?? JSON.stringify(r)))
  rows = [...new Map(rows.map((r) => [keyOf(r), r])).values()]
  for (let i = 0; i < rows.length; i += 1000) {
    const { error } = await sb.from(table).upsert(rows.slice(i, i + 1000), onConflict ? { onConflict } : undefined)
    if (error) throw new Error(`${table}: ${error.message}`)
  }
}
async function get(url: string, tries = 3): Promise<Response> {
  let last: unknown
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: UA })
      if (r.ok) return r
      last = new Error(`${r.status} ${url}`)
    } catch (e) {
      last = e
    }
    await new Promise((res) => setTimeout(res, 2000 * (i + 1)))
  }
  throw last
}
const amfiDate = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number)
  return `${String(d).padStart(2, '0')}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]}-${y}`
}

// ───────── 1. AMFI latest NAVs ─────────
async function amfiLatest(tracked: Set<string>) {
  let schemes: ReturnType<typeof parseNavAll> = []
  for (const url of ['https://portal.amfiindia.com/spages/NAVAll.txt', 'https://www.amfiindia.com/spages/NAVAll.txt']) {
    try {
      const txt = await (await get(url)).text()
      schemes = parseNavAll(txt)
      log(`AMFI ${url}: ${txt.length} bytes, ${schemes.length} schemes`)
      if (schemes.length > 1000) break
    } catch (e) {
      log(`AMFI ${url} failed: ${String(e)}`)
    }
  }
  if (schemes.length < 1000) throw new Error('AMFI NAV file could not be read')
  // a scheme code can appear twice in the file — keep the last one so upsert doesn't fail
  schemes = [...new Map(schemes.map((x) => [x.code, x])).values()]
  log(`AMFI: ${schemes.length} schemes`)
  await upsert('amfi_schemes', schemes)
  const prices = schemes.filter((s) => tracked.has(s.code)).map((s) => ({ key: `MF:${s.code}`, date: s.nav_date, price: s.nav }))
  await upsert('prices', prices, 'key,date')
  log(`AMFI: ${prices.length} tracked NAVs saved`)
}

// ───────── 2. AMFI NAV history back-fill ─────────
async function amfiHistory(tracked: Set<string>, from: string, to: string) {
  let cur = from
  let n = 0
  let ok = true
  while (cur <= to) {
    const end = addDays(cur, 30) < to ? addDays(cur, 30) : to
    const url = `https://portal.amfiindia.com/DownloadNAVHistoryReport_Po.aspx?frmdt=${amfiDate(cur)}&todt=${amfiDate(end)}`
    try {
      const txt = await (await get(url)).text()
      const rows = parseNavHistory(txt, tracked)
      await upsert('prices', rows, 'key,date')
      n += rows.length
    } catch (e) {
      ok = false
      log('AMFI history failed', cur, end, String(e))
    }
    cur = addDays(end, 1)
  }
  log(`AMFI history ${from}..${to}: ${n} NAVs`)
  return ok
}

// ───────── 3. NSE bhavcopy ─────────
async function nseDay(day: string, tracked: Set<string>, saveSymbols: boolean): Promise<boolean> {
  const ymd = day.replace(/-/g, '')
  const url = `https://nsearchives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_${ymd}_F_0000.csv.zip`
  let csv: string
  try {
    const buf = new Uint8Array(await (await get(url, 2)).arrayBuffer())
    const files = unzipSync(buf)
    csv = strFromU8(Object.values(files)[0])
  } catch {
    return false // holiday / not published / blocked
  }
  const { syms, prices } = parseBhav(csv, day, tracked)
  if (saveSymbols) await upsert('nse_symbols', syms)
  await upsert('prices', prices, 'key,date')
  log(`NSE ${day}: ${syms.length} symbols, ${prices.length} tracked`)
  return true
}

async function yahooFallback(symbols: string[], range = '10d') {
  // Used only if NSE blocks the download. Yahoo mirrors NSE closes (unofficial).
  const rows: PricePoint[] = []
  for (const s of symbols) {
    try {
      const j: any = await (await get(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(s)}.NS?range=${range}&interval=1d`, 2)).json()
      const r = j.chart.result[0]
      r.timestamp.forEach((t: number, i: number) => {
        const close = r.indicators.quote[0].close[i]
        if (close != null) rows.push({ key: `NSE:${s}`, date: todayIST(new Date(t * 1000)), price: Math.round(close * 100) / 100 })
      })
    } catch (e) {
      log('yahoo failed', s, String(e))
    }
  }
  await upsert('prices', rows, 'key,date')
  log(`Yahoo fallback: ${rows.length} closes`)
}

// ───────── 4. Month-end price history (for the Trends charts), filled a few years at a time ─────────
async function backfillMonthEnds(mfCodes: Set<string>, nseSyms: Set<string>) {
  const first = (await sb.from('txns').select('date').order('date').limit(1)).data?.[0]?.date as string | undefined
  if (!first) return
  const st = (await sb.from('settings').select('value').eq('key', 'backfill').maybeSingle()).data?.value as { done?: string[] } | undefined
  const done = new Set(st?.done ?? [])
  const months: string[] = []
  let [y, m] = first.split('-').map(Number)
  const thisMonth = today.slice(0, 7)
  for (;;) {
    const mk = `${y}-${String(m).padStart(2, '0')}`
    if (mk >= thisMonth) break
    if (!done.has(mk)) months.push(mk)
    m++
    if (m > 12) (m = 1), y++
  }
  if (!months.length) return
  const batch = months.reverse().slice(0, 30) // newest first
  let nseOk = 0
  let nseFail = 0
  for (const mk of batch) {
    const [yy, mm] = mk.split('-').map(Number)
    const end = `${mk}-${String(new Date(Date.UTC(yy, mm, 0)).getUTCDate()).padStart(2, '0')}`
    if (mfCodes.size) {
      try {
        const txt = await (await get(`https://portal.amfiindia.com/DownloadNAVHistoryReport_Po.aspx?frmdt=${amfiDate(addDays(end, -5))}&todt=${amfiDate(end)}`)).text()
        await upsert('prices', parseNavHistory(txt, mfCodes), 'key,date')
      } catch (e) {
        log(`backfill AMFI ${mk} failed: ${String(e)}`)
        continue
      }
    }
    if (nseSyms.size && nseFail < 3) {
      let got = false
      for (let d = end; d >= addDays(end, -6) && !got; d = addDays(d, -1)) {
        const dow = new Date(d + 'T00:00:00Z').getUTCDay()
        if (dow === 0 || dow === 6) continue
        got = await nseDay(d, nseSyms, false)
      }
      if (got) nseOk++
      else nseFail++
    }
    done.add(mk)
  }
  if (nseSyms.size && nseFail >= 3) await yahooMonthly([...nseSyms])
  await sb.from('settings').upsert({ key: 'backfill', value: { done: [...done].sort() } })
  log(`Month-end history: ${batch.length} months filled (${months.length - batch.length} left)${nseSyms.size ? `, NSE ok ${nseOk}` : ''}`)
}

async function yahooMonthly(symbols: string[]) {
  const rows: PricePoint[] = []
  for (const s of symbols) {
    try {
      const j: any = await (await get(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(s)}.NS?range=10y&interval=1mo`, 2)).json()
      const r = j.chart.result[0]
      r.timestamp.forEach((t: number, i: number) => {
        const close = r.indicators.quote[0].close[i]
        if (close == null) return
        const d = new Date(t * 1000 + 6 * 3600000)
        const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10)
        if (end < today) rows.push({ key: `NSE:${s}`, date: end, price: Math.round(close * 100) / 100 })
      })
    } catch {
      /* delisted / renamed symbols */
    }
  }
  await upsert('prices', rows, 'key,date')
  log(`Yahoo monthly history: ${rows.length} month-end closes (NSE archive blocked)`)
}

// ───────── main ─────────
async function main() {
  const instruments = await all<Instrument>('instruments')
  const sips = (await all<Sip>('sips')).map((s) => ({ ...s, amount: Number(s.amount) }))
  const pending = (await all<Txn>('txns', '*', (q) => q.eq('status', 'pending'))).map((t) => ({ ...t, units: t.units == null ? null : Number(t.units), amount: t.amount == null ? null : Number(t.amount) }))
  const rulesRow = await sb.from('settings').select('value').eq('key', 'tax_rules').maybeSingle()
  const rules: TaxRules = { ...DEFAULT_RULES, ...((rulesRow.data?.value as TaxRules) ?? {}) }
  const mfCodes = new Set(instruments.filter((i) => i.kind === 'MF').map((i) => i.code))
  const nseSyms = new Set(instruments.filter((i) => i.kind !== 'MF').map((i) => i.code))

  // Which past dates do we need prices for? (every open SIP instalment / waiting order)
  const instById = new Map(instruments.map((i) => [i.id, i]))
  const loadBuys = async () => {
    const ids = [...new Set(sips.filter((s) => s.active).map((s) => s.instrument_id))]
    if (!ids.length) return []
    return (await all<Txn>('txns', '*', (q) => q.eq('type', 'BUY').in('instrument_id', ids))).map((t) => ({ ...t, amount: t.amount == null ? null : Number(t.amount) }))
  }
  const needs: { key: string; inst: Instrument; from: string }[] = []
  for (const o of openInstalments(sips, instruments, await loadBuys(), today)) if (!o.have) needs.push({ key: priceKey(o.inst), inst: o.inst, from: o.due })
  for (const t of pending) {
    const i = instById.get(t.instrument_id)
    if (i) needs.push({ key: priceKey(i), inst: i, from: t.after_cutoff ? addDays(t.date, 1) : t.date })
  }
  const loadBook = async () => {
    if (!needs.length) return new PriceBook()
    const from = needs.reduce((m, n) => (n.from < m ? n.from : m), today)
    const keys = [...new Set(needs.map((n) => n.key))]
    const pts: PricePoint[] = []
    for (let i = 0; i < keys.length; i += 50) pts.push(...(await all<PricePoint>('prices', 'key,date,price', (q) => q.gte('date', from).in('key', keys.slice(i, i + 50)))))
    return new PriceBook(pts.map((p) => ({ ...p, price: Number(p.price) })))
  }
  /** instalments/orders whose exact price is not in the database yet */
  const unmet = async () => {
    const book = await loadBook()
    return needs.filter((n) => {
      const p = book.onOrAfter(n.key, n.from, today)
      return !p || !noGap(n.from, p.date)
    })
  }
  log(`today ${today}; ${sips.filter((s) => s.active).length} running SIPs, ${needs.length} instalments/orders to price; ${mfCodes.size} funds, ${nseSyms.size} stocks/ETFs tracked`)

  try {
    await amfiLatest(mfCodes)
  } catch (e) {
    problem = true
    log('AMFI latest failed: ' + String(e))
  }
  /** periods whose NAVs were fully downloaded: a missing day there is a holiday, not a gap */
  const complete: { from: string; to: string }[] = []
  try {
    // only the weeks that are needed, joined where they overlap
    const wins: { from: string; to: string }[] = []
    for (const n of (await unmet()).filter((x) => x.inst.kind === 'MF').sort((a, b) => a.from.localeCompare(b.from))) {
      const to = addDays(n.from, 7) < addDays(today, -1) ? addDays(n.from, 7) : addDays(today, -1)
      if (n.from > to) continue
      const w = wins[wins.length - 1]
      if (w && n.from <= addDays(w.to, 1)) w.to = to > w.to ? to : w.to
      else wins.push({ from: n.from, to })
    }
    for (const w of wins.slice(0, 40)) if (await amfiHistory(mfCodes, w.from, w.to)) complete.push(w)
    if (wins.length > 40) log(`${wins.length - 40} older periods left for the next run`)
  } catch (e) {
    problem = true
    log('AMFI history failed: ' + String(e))
  }

  if (nseSyms.size) {
    const tried = new Map<string, boolean>()
    const day = async (d: string, saveSymbols = false) => {
      if (!tried.has(d)) tried.set(d, await nseDay(d, nseSyms, saveSymbols))
      return tried.get(d)!
    }
    const weekday = (d: string) => ![0, 6].includes(new Date(d + 'T00:00:00Z').getUTCDay())
    try {
      // latest close: today, or the last trading day if today's file isn't out
      for (let d = today, n = 0; n < 5; d = addDays(d, -1)) {
        if (!weekday(d)) continue
        n++
        if (await day(d, true)) break
      }
      // the exact days that SIP instalments / orders need, however old
      for (const n of (await unmet()).filter((x) => x.inst.kind !== 'MF')) {
        for (let d = n.from; d <= today && d <= addDays(n.from, 7); d = addDays(d, 1)) if (weekday(d) && (await day(d))) break
      }
    } catch (e) {
      problem = true
      log('NSE failed: ' + String(e))
    }
    try {
      if (![...tried.values()].some(Boolean)) {
        log('NSE bhavcopy not reachable, using Yahoo fallback')
        await yahooFallback([...nseSyms])
      }
      // still missing (NSE blocked, or an archive day not available)
      const left = (await unmet()).filter((x) => x.inst.kind !== 'MF' && x.from < today)
      if (left.length) {
        const oldest = left.reduce((m, n) => (n.from < m ? n.from : m), today)
        await yahooFallback([...new Set(left.map((n) => n.inst.code))], oldest > addDays(today, -28) ? '1mo' : oldest > addDays(today, -360) ? '1y' : '5y')
      }
    } catch (e) {
      problem = true
      log('Yahoo fallback failed: ' + String(e))
    }
  }

  try {
    const ib = parseIbja(await (await get('https://ibjarates.com/')).text())
    if (ib) {
      await sb.from('settings').upsert({ key: 'metal_rates', value: { ...ib, date: ib.date || today, source: 'IBJA' } })
      log(`IBJA: gold 999 ₹${ib.gold24}/g, silver ₹${ib.silver}/g (${ib.date})`)
    } else log('IBJA: rates not found on page')
  } catch (e) {
    log('IBJA failed: ' + String(e))
  }

  try {
    await backfillMonthEnds(mfCodes, nseSyms)
  } catch (e) {
    log('Month-end history failed: ' + String(e))
  }

  // SIPs + pending orders. Entries are read again here, so anything added meanwhile isn't duplicated.
  const must = ({ error }: { error: { message: string } | null }) => {
    if (error) throw new Error(error.message)
  }
  const book = await loadBook()
  const run = runSips(sips, instruments, book, today, rules, await loadBuys(), {
    strict: (i, due) => i.kind === 'MF' && !complete.some((w) => w.from <= due && due <= w.to),
  })
  if (run.newTxns.length) must(await sb.from('txns').upsert(run.newTxns, { onConflict: 'id', ignoreDuplicates: true }))
  for (const u of run.sipUpdates) must(await sb.from('sips').update({ last_run_date: u.last_run_date }).eq('id', u.id))
  const fills = fillPending(pending, instruments, book, today, rules)
  for (const f of fills) must(await sb.from('txns').update(f.patch).eq('id', f.id).eq('status', 'pending'))
  log(`SIP instalments added: ${run.newTxns.length}; pending orders filled: ${fills.length}`)
  const sipName = (id: string) => instById.get(sips.find((s) => s.id === id)?.instrument_id ?? '')?.name ?? id
  for (const t of run.newTxns) log('  +', instById.get(t.instrument_id)?.name, t.date, t.amount, '@', t.price)
  for (const w of run.waiting) log('  waiting for price:', sipName(w.sip_id), 'due', w.due)
  for (const w of run.tooSmall) log('  amount too small for one unit:', sipName(w.sip_id), 'due', w.due, 'price', w.price)
  waiting = run.waiting.length
}

main()
  .then(() => saveStatus(!problem))
  .catch(async (e) => {
    console.error(e)
    log('FAILED: ' + (e?.message ?? String(e)))
    await saveStatus(false).catch(() => {})
    process.exit(1)
  })
