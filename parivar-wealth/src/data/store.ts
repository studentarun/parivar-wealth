import type { AppUser, DBState, Perms, PricePoint, SchemeRow, StockRow } from '../core/types'

export type Table = 'holders' | 'instruments' | 'txns' | 'sips' | 'assets'

export interface AuditRow {
  id: number
  at: string
  email: string
  action: string
  tbl: string
  details: Record<string, unknown>
}

export interface Store {
  mode: 'demo' | 'live'
  loadAll(): Promise<DBState>
  insert<T>(table: Table, rows: object[]): Promise<T[]>
  update(table: Table, id: string, patch: object): Promise<void>
  remove(table: Table, id: string): Promise<void>
  saveSetting(key: string, value: unknown): Promise<void>
  getSetting<T>(key: string): Promise<T | null>
  searchSchemes(q: string): Promise<SchemeRow[]>
  searchStocks(q: string): Promise<StockRow[]>
  /** price points for a key on/after a date (for lumpsum buys) */
  pricesFrom(key: string, from: string): Promise<PricePoint[]>
  // users & auth
  currentUser(): Promise<AppUser | null>
  listUsers(): Promise<AppUser[]>
  updateUser(user_id: string, patch: { role?: string; perms?: Perms; display_name?: string }): Promise<void>
  removeUser(user_id: string): Promise<void>
  audit(limit: number): Promise<AuditRow[]>
  signOut(): Promise<void>
  /** move every entry and SIP of one family member to another (to merge duplicates) */
  reassignHolder(from: string, to: string): Promise<void>
  /** photos and files: upload one, returns a storage path; photoUrl gives a viewable link */
  uploadPhoto(blob: Blob, name: string): Promise<string>
  photoUrl(path: string): Promise<string>
  removePhoto(path: string): Promise<void>
  /** full price history (for trend charts) */
  allPrices(): Promise<PricePoint[]>
  /** demo only: wipe everything */
  reset?(): Promise<void>
  /** demo only: seed the AMFI scheme list from an Excel sheet */
  seedSchemes?(rows: SchemeRow[]): Promise<void>
  /** onlyNew: never overwrite a price that is already there */
  addPrices(rows: PricePoint[], onlyNew?: boolean): Promise<void>
  // ── backup / restore / incremental upload ──
  /** insert rows that carry their own id. ignore = leave existing rows alone, otherwise overwrite them */
  upsert(table: Table, rows: object[], ignore?: boolean): Promise<void>
  removeMany(table: Table, ids: string[]): Promise<void>
  allSettings(): Promise<Record<string, unknown>>
  /** a saved photo or file itself, for the backup */
  fileBlob(path: string): Promise<Blob>
  /** put a backed-up photo back; returns the path to store on the asset */
  putPhoto(path: string, blob: Blob): Promise<string>
}

/** Readable text for any error (database errors are plain objects, not Error instances). */
export function errText(e: unknown): string {
  if (typeof e === 'string') return e
  const x = e as { message?: string; details?: string; hint?: string; code?: string } | null
  let m = x?.message || ''
  if (!m && e instanceof Event) return 'the file could not be read'
  if (!m) return 'something unexpected went wrong. Check your internet connection and try again'
  if (/failed to fetch|networkerror|load failed/i.test(m)) return 'no connection to the database. Check your internet and try again'
  if (/dynamically imported module|importing a module/i.test(m)) return 'the app was updated while this page was open. Reload the page and try again'
  if (x?.code === '42501' || /row-level security/i.test(m)) return "your login doesn't have permission for this. Ask the family admin"
  if (/exceeded the maximum allowed size|payload too large/i.test(m)) return 'the file is too big for the storage limit'
  if (/bucket not found/i.test(m)) return 'photo storage is not set up in Supabase. Run supabase/migrate-003-storage.sql in the SQL Editor once'
  if (/jwt expired/i.test(m)) return 'your login has expired. Sign in again'
  if (x?.details && !m.includes(x.details)) m += ` (${x.details})`
  return m
}

export const ALL_PERMS: Perms = { add: true, withdraw: true, delete: true, settings: true, holders: [] }

export const uid = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
      })
