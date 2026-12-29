// One-file backup of everything the family has entered, and restore from that file.
// Works the same for the live database and for demo mode, because it only uses the Store interface.
import { dataUrlToBlob } from '../app/photo'
import { reconcile, type BookTxn, type SheetTxn } from '../core/reconcile'
import type { Asset } from '../core/assets'
import { priceKey, type AppUser, type DBState, type Holder, type Instrument, type PricePoint, type Sip, type Txn } from '../core/types'
import { errText, type Store, type Table } from './store'

export interface BackupFile {
  app: 'parivar-wealth'
  format: 1
  created_at: string
  holders: Holder[]
  instruments: Instrument[]
  sips: Sip[]
  txns: Txn[]
  assets: Asset[]
  prices: [key: string, date: string, price: number][]
  settings: Record<string, unknown>
  users: Pick<AppUser, 'email' | 'display_name' | 'role' | 'perms'>[]
  /** storage path → data: URL */
  photos: Record<string, string>
}

/** Bookkeeping of the nightly job: rebuilt by itself, so never restored. */
const SKIP_SETTINGS = ['nightly_status', 'backfill', 'last_backup']

const COLS: Record<Table, string[]> = {
  holders: ['id', 'name', 'relation', 'other_income', 'clubbed_with', 'sort', 'created_at', 'email', 'regime', 'age_group', 'income', 'income_override'],
  instruments: ['id', 'kind', 'code', 'name', 'tax_class', 'category', 'exit_load_pct', 'exit_load_days', 'keep'],
  sips: ['id', 'holder_id', 'instrument_id', 'amount', 'day', 'start_date', 'end_date', 'active', 'last_run_date', 'created_at', 'charges'],
  txns: ['id', 'holder_id', 'instrument_id', 'date', 'type', 'units', 'price', 'amount', 'status', 'source', 'sip_id', 'after_cutoff', 'note', 'created_by', 'created_at'],
  assets: ['id', 'holder_id', 'type', 'name', 'details', 'value_override', 'photos', 'notes', 'active', 'created_at', 'updated_at'],
}
const pick = <T extends object>(t: Table, r: T) => Object.fromEntries(COLS[t].filter((c) => (r as Record<string, unknown>)[c] !== undefined).map((c) => [c, (r as Record<string, unknown>)[c]])) as T

export async function makeBackup(store: Store, withPhotos: boolean, step: (m: string) => void = () => {}): Promise<{ file: BackupFile; missedPhotos: number }> {
  step('Reading entries…')
  const [db, prices, settings, users] = await Promise.all([store.loadAll(), store.allPrices(), store.allSettings(), store.listUsers()])
  const photos: Record<string, string> = {}
  let missedPhotos = 0
  if (withPhotos) {
    const paths = db.assets.flatMap((a) => a.photos ?? []).filter((p) => !p.startsWith('data:'))
    for (let i = 0; i < paths.length; i++) {
      step(`Photo ${i + 1} of ${paths.length}…`)
      try {
        photos[paths[i]] = await store.photoData(paths[i])
      } catch {
        missedPhotos++
      }
    }
  }
  const file: BackupFile = {
    app: 'parivar-wealth',
    format: 1,
    created_at: new Date().toISOString(),
    holders: db.holders.map((r) => pick('holders', r)),
    instruments: db.instruments.map((r) => pick('instruments', r)),
    sips: db.sips.map((r) => pick('sips', r)),
    txns: db.txns.map((r) => pick('txns', r)),
    assets: db.assets.map((r) => pick('assets', r)),
    prices: prices.map((p) => [p.key, p.date, p.price]),
    settings: Object.fromEntries(Object.entries(settings).filter(([k]) => !SKIP_SETTINGS.includes(k))),
    users: users.map((u) => ({ email: u.email, display_name: u.display_name, role: u.role, perms: u.perms })),
    photos,
  }
  return { file, missedPhotos }
}

export const backupName = (at = new Date()) => {
  const p = (n: number) => String(n).padStart(2, '0')
  return `parivar-wealth-backup-${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}.json`
}

/** Read and fully check a backup file. Throws a readable error; nothing is changed in the app. */
export function parseBackup(text: string): BackupFile {
  let b: BackupFile
  try {
    b = JSON.parse(text)
  } catch {
    throw new Error('This is not a complete backup file. It may have been cut off while downloading. Try another copy.')
  }
  if (!b || typeof b !== 'object' || b.app !== 'parivar-wealth') throw new Error('This is not a Parivar Wealth backup file.')
  if (b.format !== 1) throw new Error('This backup was made by a newer version of the app. Update the app first.')
  for (const k of ['holders', 'instruments', 'sips', 'txns', 'assets', 'prices'] as const) if (!Array.isArray(b[k])) throw new Error(`The backup file is damaged: "${k}" is missing.`)
  const isDate = (d: unknown) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)
  const numOk = (n: unknown) => n == null || (typeof n === 'number' && Number.isFinite(n))
  const H = new Set(b.holders.map((h) => h.id))
  const I = new Set(b.instruments.map((i) => i.id))
  const S = new Set(b.sips.map((s) => s.id))
  const bad = (what: string, n: number) => {
    throw new Error(`The backup file is damaged: ${what} (item ${n + 1}). Nothing was changed.`)
  }
  b.holders.forEach((h, n) => (h.id && h.name) || bad('family member', n))
  b.instruments.forEach((i, n) => (i.id && i.code && ['MF', 'STOCK', 'ETF'].includes(i.kind)) || bad('fund', n))
  b.sips.forEach((s, n) => (s.id && H.has(s.holder_id) && I.has(s.instrument_id) && isDate(s.start_date) && numOk(s.amount)) || bad('SIP', n))
  b.txns.forEach((t, n) => (t.id && H.has(t.holder_id) && I.has(t.instrument_id) && isDate(t.date) && ['BUY', 'SELL'].includes(t.type) && numOk(t.units) && numOk(t.price) && numOk(t.amount)) || bad('entry', n))
  b.assets.forEach((a, n) => (a.id && a.type && (a.holder_id == null || H.has(a.holder_id))) || bad('asset', n))
  b.prices.forEach((p, n) => (Array.isArray(p) && typeof p[0] === 'string' && isDate(p[1]) && Number.isFinite(p[2])) || bad('price', n))
  for (const t of b.txns) if (t.sip_id && !S.has(t.sip_id)) t.sip_id = null
  for (const h of b.holders) if (h.clubbed_with && !H.has(h.clubbed_with)) h.clubbed_with = null
  b.settings ??= {}
  b.users ??= []
  b.photos ??= {}
  return b
}

export type RestoreMode = 'merge' | 'replace'
export interface RestorePlan {
  mode: RestoreMode
  holders: Holder[]
  instruments: Instrument[]
  sips: Sip[]
  txns: Txn[]
  assets: Asset[]
  settings: [string, unknown][]
  /** replace only: rows in the app that are not in the backup */
  remove: Record<Table, string[]>
  /** rows in the backup that the app already has (merge) */
  already: number
  /** backup member id → id in the app */
  holderMap: Map<string, string>
}

/**
 * Work out what a restore would do.
 * merge   = add what the app doesn't have; never touch or remove existing rows.
 * replace = make the app equal to the backup. Rows are written first and extra rows removed last,
 *           so a lost connection in the middle can't leave less data than before.
 */
export function planRestore(b: BackupFile, db: DBState, settings: Record<string, unknown>, mode: RestoreMode): RestorePlan {
  const replace = mode === 'replace'
  let already = 0
  // family members and funds may have other ids here (e.g. after re-creating the database): match by name / code
  const hMap = new Map<string, string>()
  const hUsed = new Set<string>()
  const hNew: Holder[] = []
  const nm = (h: Holder) => h.name.trim().toLowerCase()
  for (const h of b.holders) {
    const hit = db.holders.find((x) => x.id === h.id) ?? db.holders.find((x) => !hUsed.has(x.id) && !b.holders.some((y) => y.id === x.id) && nm(x) === nm(h))
    hMap.set(h.id, hit?.id ?? h.id)
    if (hit) hUsed.add(hit.id)
    if (hit && !replace) already++
    else hNew.push(h)
  }
  const iMap = new Map<string, string>()
  const iNew: Instrument[] = []
  for (const i of b.instruments) {
    // kind + code is unique in the database, so that match comes first
    const hit = db.instruments.find((x) => x.kind === i.kind && x.code === i.code) ?? db.instruments.find((x) => x.id === i.id) ?? (replace ? undefined : db.instruments.find((x) => priceKey(x) === priceKey(i)))
    iMap.set(i.id, hit?.id ?? i.id)
    if (hit && !replace) already++
    else iNew.push({ ...i, id: hit?.id ?? i.id })
  }
  const holders = hNew.map((h) => ({ ...h, id: hMap.get(h.id)!, clubbed_with: h.clubbed_with ? hMap.get(h.clubbed_with)! : null }))

  const sMap = new Map<string, string>()
  const sips: Sip[] = []
  const sUsed = new Set<string>()
  for (const s of b.sips) {
    const row = { ...s, holder_id: hMap.get(s.holder_id)!, instrument_id: iMap.get(s.instrument_id)! }
    const hit =
      db.sips.find((x) => x.id === s.id) ??
      (replace ? undefined : db.sips.find((x) => !sUsed.has(x.id) && x.holder_id === row.holder_id && x.instrument_id === row.instrument_id && x.day === s.day && Math.abs(x.amount - s.amount) < 0.01))
    sMap.set(s.id, hit?.id ?? s.id)
    if (hit) sUsed.add(hit.id)
    if (hit && !replace) already++
    else sips.push(row)
  }

  const rows = b.txns.map((t) => ({ ...t, holder_id: hMap.get(t.holder_id)!, instrument_id: iMap.get(t.instrument_id)!, sip_id: t.sip_id ? sMap.get(t.sip_id)! : null }))
  let txns = rows
  if (!replace) {
    const have = new Set(db.txns.map((t) => t.id))
    const inFile = new Set(rows.map((t) => t.id))
    const rest = rows.filter((t) => !have.has(t.id)).map((t) => ({ ...t, holder: t.holder_id, key: t.instrument_id })) as (Txn & SheetTxn)[]
    const book = db.txns.filter((t) => !inFile.has(t.id)).map((t) => ({ ...t, holder: t.holder_id, key: t.instrument_id })) as BookTxn[]
    const add = new Set(reconcile(rest, book).add.map((t) => t.id))
    txns = rows.filter((t) => add.has(t.id))
    already += rows.length - txns.length
  }

  const assets: Asset[] = []
  for (const a of b.assets) {
    const row = { ...a, holder_id: a.holder_id ? hMap.get(a.holder_id)! : null }
    const hit = db.assets.find((x) => x.id === a.id) ?? db.assets.find((x) => x.type === a.type && x.name === a.name && x.holder_id === row.holder_id)
    if (hit && !replace) already++
    else assets.push(row)
  }

  const sets = Object.entries(b.settings).filter(([k]) => !SKIP_SETTINGS.includes(k) && (replace || settings[k] == null))
  const extra = (have: { id: string }[], keep: { id: string }[]) => {
    const k = new Set(keep.map((x) => x.id))
    return replace ? have.filter((x) => !k.has(x.id)).map((x) => x.id) : []
  }
  return {
    mode,
    holders,
    instruments: iNew,
    sips,
    txns,
    assets,
    // the FIRE plan stores member ids too
    settings: sets.map(([k, v]) => {
      const f = v as { holders?: string[] } | null
      return k === 'fire_plan' && Array.isArray(f?.holders) ? [k, { ...f, holders: f.holders.map((h) => hMap.get(h) ?? h) }] : [k, v]
    }),
    remove: { txns: extra(db.txns, txns), sips: extra(db.sips, sips), assets: extra(db.assets, assets), instruments: extra(db.instruments, iNew), holders: extra(db.holders, holders) },
    already,
    holderMap: hMap,
  }
}

export async function applyRestore(store: Store, b: BackupFile, p: RestorePlan, me: AppUser, step: (m: string) => void = () => {}): Promise<{ warnings: string[] }> {
  const warnings: string[] = []
  const ignore = p.mode === 'merge'
  step('Family members…')
  if (p.holders.length) await store.upsert('holders', p.holders.map((r) => pick('holders', r)), ignore)
  step('Funds and stocks…')
  if (p.instruments.length) await store.upsert('instruments', p.instruments.map((r) => pick('instruments', r)), ignore)
  step('SIPs…')
  if (p.sips.length) await store.upsert('sips', p.sips.map((r) => pick('sips', r)), ignore)
  step(`${p.txns.length} entries…`)
  if (p.txns.length) await store.upsert('txns', p.txns.map((r) => pick('txns', r)), ignore)

  const map = new Map<string, string>()
  const todo = [...new Set(p.assets.flatMap((a) => a.photos ?? []))]
  let lost = 0
  for (let i = 0; i < todo.length; i++) {
    const data = todo[i].startsWith('data:') ? todo[i] : b.photos[todo[i]]
    if (!data) continue // backup made without photos: the link stays, in case the photo is still in storage
    step(`Photo ${i + 1} of ${todo.length}…`)
    try {
      map.set(todo[i], await store.putPhoto(todo[i], dataUrlToBlob(data)))
    } catch (e) {
      lost++
      if (lost === 1) warnings.push(`Some photos could not be restored: ${errText(e)}`)
    }
  }
  step('Other assets…')
  if (p.assets.length) await store.upsert('assets', p.assets.map((r) => pick('assets', { ...r, photos: (r.photos ?? []).map((x) => map.get(x) ?? x).filter((x) => store.mode === 'demo' || !x.startsWith('data:')) })), ignore)

  step(`${b.prices.length.toLocaleString('en-IN')} prices…`)
  await store.addPrices(b.prices.map(([key, date, price]): PricePoint => ({ key, date, price })), ignore)
  step('Settings…')
  for (const [k, v] of p.settings) await store.saveSetting(k, v)
  if (store.mode === 'live') {
    // permissions of people who already have a login here. Never makes anyone an admin.
    for (const u of await store.listUsers()) {
      const old = b.users.find((x) => x.email && x.email.toLowerCase() === u.email?.toLowerCase())
      if (!old || u.user_id === me.user_id || old.role !== 'member' || u.role === 'admin' || (ignore && u.role !== 'pending')) continue
      await store.updateUser(u.user_id, { role: 'member', perms: { ...old.perms, holders: (old.perms.holders ?? []).map((h) => p.holderMap.get(h) ?? h) } })
    }
  }
  if (p.mode === 'replace') {
    step('Removing entries that are not in the backup…')
    for (const t of ['txns', 'sips', 'assets', 'instruments', 'holders'] as const) if (p.remove[t].length) await store.removeMany(t, p.remove[t])
  }
  return { warnings }
}
