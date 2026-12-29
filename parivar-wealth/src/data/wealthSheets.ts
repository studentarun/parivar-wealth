// The wealth part of the Excel workbook: which sheets and columns exist, and what an uploaded
// workbook would change. Reading only; nothing here touches the database.
import * as XLSX from 'xlsx'
import { parseMapLink } from '../app/photo'
import { ASSET_TYPES, type Asset, type AssetType } from '../core/assets'
import { fmtDate, toISODate } from '../core/dates'
import { addChange, type LoanChange, type Prepayment } from '../core/loan'
import type { Holder } from '../core/types'
import { FIELDS, NOMINEE_FIELD, SHARE_FIELD, type FieldDef } from '../pages/wealth/fields'

export const SHEET: Record<AssetType, string> = {
  fd: 'Fixed deposits', gold: 'Gold', silver: 'Silver', diamond: 'Diamonds', property: 'Property', epf: 'EPF', ppf: 'PPF', nps: 'NPS',
  sgb: 'Gold bonds', cash: 'Cash & savings', insurance: 'Insurance', vehicle: 'Vehicles', loan: 'Loans', other: 'Other wealth',
}
export const LOAN_CHANGES = 'Loan changes'
export const JOINT = 'Family / joint'

export interface Column {
  h: string
  k: string
  kind: FieldDef['kind'] | 'id' | 'member'
  options?: FieldDef['options']
  hint?: string
  /** percentage: a cell typed as 7% holds 0.07 */
  pct?: boolean
}
const fieldCol = (f: FieldDef): Column => ({ h: f.label, k: f.k, kind: f.kind, options: f.options, hint: f.hint, pct: f.label.includes('%') })

export function columns(t: AssetType): Column[] {
  return [
    { h: 'Name', k: '@name', kind: 'text', hint: 'To recognise it, e.g. SBI FD 2025' },
    { h: 'Whose', k: '@member', kind: 'member', hint: `Family member, or "${JOINT}"` },
    ...FIELDS[t].filter((f) => f.k !== 'prepaid').map(fieldCol),
    ...(t === 'property' ? [fieldCol(SHARE_FIELD), { h: 'Map location', k: '@map', kind: 'text', hint: 'Google Maps link, or 27.59, 78.05' } as Column] : []),
    ...(t === 'insurance' ? [] : [fieldCol(NOMINEE_FIELD)]),
    ...(t === 'loan' ? [] : [{ h: 'Value if you know it (₹)', k: '@value', kind: 'number', hint: 'Leave blank to let the app calculate' } as Column]),
    { h: 'Notes', k: '@notes', kind: 'text' },
    { h: 'App ID (do not change)', k: '@id', kind: 'id', hint: 'Filled by the app. Leave blank for new rows' },
  ]
}
export const LOAN_COLS: Column[] = [
  { h: 'Loan name', k: 'name', kind: 'text', hint: 'Same name as in the Loans sheet' },
  { h: 'Whose', k: 'member', kind: 'member' },
  { h: 'From / prepaid on', k: 'from', kind: 'date' },
  { h: 'To (blank = present)', k: 'to', kind: 'date' },
  { h: 'Interest rate (%)', k: 'rate', kind: 'number', pct: true },
  { h: 'EMI (₹)', k: 'emi', kind: 'number' },
  { h: 'Prepayment (₹)', k: 'prepaid', kind: 'number', hint: 'For a prepayment fill only this and its date' },
  { h: 'App ID (do not change)', k: 'id', kind: 'id' },
]

/** What a cell shows for a saved asset. */
export function cellOf(a: Asset, c: Column, member: (id: string | null) => string): string | number | null {
  const d = a.details ?? {}
  switch (c.k) {
    case '@name': return a.name
    case '@member': return a.holder_id ? member(a.holder_id) : JOINT
    case '@map': return d.lat != null ? `${d.lat}, ${d.lng}` : null
    case '@value': return a.value_override ?? null
    case '@notes': return a.notes ?? null
    case '@id': return a.id
  }
  const v = d[c.k]
  if (v == null || v === '') return null
  if (c.kind === 'select') return c.options?.find((o) => o.v === String(v))?.label ?? String(v)
  return c.kind === 'number' ? Number(v) : String(v)
}

export interface WealthPlan {
  /** the workbook has at least one wealth sheet */
  found: boolean
  add: { row: Omit<Asset, 'id'>; member: string | null; sheet: string }[]
  update: { asset: Asset; patch: Partial<Asset>; member?: string | null; changes: string[] }[]
  same: number
  problems: string[]
}

const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}%]+/gu, '')
const text = (v: unknown) => String(v ?? '').trim()

type Cell = { v?: unknown; w?: string } | undefined
interface Row {
  n: number
  get: (h: string) => Cell
}
function rows(wb: XLSX.WorkBook, sheet: string): { rows: Row[]; has: (h: string) => boolean } | null {
  const sn = wb.SheetNames.find((x) => norm(x) === norm(sheet))
  if (!sn) return null
  const ws = wb.Sheets[sn]
  if (!ws['!ref']) return { rows: [], has: () => false }
  const R = XLSX.utils.decode_range(ws['!ref'])
  const at = (r: number, c: number): Cell => ws[XLSX.utils.encode_cell({ r, c })]
  const filled = (c: Cell) => c?.v != null && text(c.v) !== ''
  let top = R.s.r
  while (top <= Math.min(R.e.r, R.s.r + 10) && !Array.from({ length: R.e.c + 1 }, (_, c) => norm(at(top, c)?.v)).some((x) => x === 'whose')) top++
  const head = new Map<string, number>()
  for (let c = R.s.c; c <= R.e.c; c++) if (filled(at(top, c))) head.set(norm(at(top, c)!.v), c)
  if (!head.has('whose')) return { rows: [], has: () => false }
  const out: Row[] = []
  for (let r = top + 1; r <= R.e.r; r++) {
    let any = false
    for (const c of head.values()) if (filled(at(r, c))) any = true
    if (any) out.push({ n: r + 1, get: (h) => (head.has(norm(h)) && filled(at(r, head.get(norm(h))!)) ? at(r, head.get(norm(h))!) : undefined) })
  }
  return { rows: out, has: (h) => head.has(norm(h)) }
}

function read(c: Column, cell: NonNullable<Cell>): { v: string | number } | { bad: string } {
  const raw = cell.v
  if (c.kind === 'number') {
    const n = typeof raw === 'number' ? raw : Number(text(raw).replace(/[,₹\s%]|Rs\.?/gi, ''))
    if (!Number.isFinite(n)) return { bad: `"${text(raw)}" is not a number` }
    if (n < 0) return { bad: 'must not be negative' }
    return { v: c.pct && typeof raw === 'number' && /%\s*$/.test(cell.w ?? '') ? Math.round(n * 1e6) / 1e4 : n }
  }
  if (c.kind === 'date') {
    const d = toISODate(raw)
    return d ? { v: d } : { bad: `date "${text(cell.w ?? raw)}" not understood` }
  }
  if (c.kind === 'select') {
    const o = c.options!.find((x) => norm(x.label) === norm(raw) || norm(x.v) === norm(raw))
    return o ? { v: o.v } : { bad: `"${text(raw)}" is not one of the choices` }
  }
  return { v: text(raw) }
}
const alike = (a: unknown, b: unknown) => (typeof b === 'number' ? a != null && a !== '' && Math.abs(Number(a) - b) < 1e-6 : text(a) === text(b))
const show = (c: Column, v: unknown) => (v == null || v === '' ? 'blank' : c.kind === 'date' ? fmtDate(String(v)) : c.kind === 'number' ? Number(v).toLocaleString('en-IN', { maximumFractionDigits: 4 }) : c.kind === 'select' ? (c.options?.find((o) => o.v === String(v))?.label ?? String(v)) : String(v))

/**
 * Compare the wealth sheets with the app. Rules that protect existing data:
 * a blank cell never erases anything, a missing row never deletes anything.
 */
export function parseWealth(wb: XLSX.WorkBook, assets: Asset[], holders: Holder[], today: string): WealthPlan {
  const plan: WealthPlan = { found: false, add: [], update: [], same: 0, problems: [] }
  const hid = new Map(holders.map((h) => [h.name.trim().toLowerCase(), h.id]))
  const taken = new Set<string>()
  // loans of this upload, for the "Loan changes" sheet
  const loans: { id?: string; name: string; member: string | null; details: Record<string, any>; touch: (what: string) => void }[] = []

  for (const { v: type, label } of ASSET_TYPES) {
    const sh = rows(wb, SHEET[type])
    if (!sh) continue
    plan.found = true
    const cols = columns(type)
    const todo = sh.rows.map((r) => {
      const vals: Record<string, string | number> = {}
      for (const c of cols) {
        const cell = r.get(c.h)
        if (!cell) continue
        const x = read(c, cell)
        if ('bad' in x) plan.problems.push(`${SHEET[type]} row ${r.n}, ${c.h}: ${x.bad}, so this cell is ignored`)
        else vals[c.k] = x.v
      }
      const m = vals['@member'] as string | undefined
      const member = m == null ? undefined : /^(family|joint|family\s*\/\s*joint)$/i.test(m) ? null : m
      return { r, vals, member, hit: undefined as Asset | undefined }
    })
    // rows with an app ID first, so a new row can't take their place
    for (const t of todo) {
      const id = t.vals['@id']
      if (id == null || taken.has(String(id))) continue
      t.hit = assets.find((a) => a.id === id && a.type === type)
      if (t.hit) taken.add(t.hit.id)
    }
    for (const t of todo) {
      if (t.hit) continue
      const name = text(t.vals['@name'] || label).toLowerCase()
      const holder = t.member == null ? null : (hid.get(t.member.toLowerCase()) ?? '?')
      t.hit = assets.find((a) => a.type === type && !taken.has(a.id) && a.name.trim().toLowerCase() === name && (t.member === undefined || (a.holder_id ?? null) === holder))
      if (t.hit) taken.add(t.hit.id)
    }

    for (const { r, vals, member, hit } of todo) {
      const details: Record<string, any> = {}
      for (const c of cols) if (!c.k.startsWith('@') && vals[c.k] !== undefined) details[c.k] = vals[c.k]
      if (vals['@map']) {
        const p = parseMapLink(String(vals['@map']))
        if (p) Object.assign(details, p)
        else plan.problems.push(`${SHEET[type]} row ${r.n}: map location not understood, so it is ignored`)
      }
      if (!hit) {
        const real = Object.keys(vals).some((k) => k !== '@id' && k !== '@member' && k !== '@name')
        if (!real) {
          plan.problems.push(`${SHEET[type]} row ${r.n}: only a name, no figures, row skipped`)
          continue
        }
        for (const f of FIELDS[type]) if (details[f.k] == null && f.def != null) details[f.k] = f.def
        if (details.outstanding && !details.outstanding_date) details.outstanding_date = today
        if (member === undefined) plan.problems.push(`${SHEET[type]} row ${r.n}: "Whose" is blank, saved as ${JOINT}`)
        const row = { holder_id: null, type, name: text(vals['@name']) || label, details, value_override: (vals['@value'] as number) ?? null, notes: (vals['@notes'] as string) ?? null, active: true, photos: [] }
        plan.add.push({ row, member: member ?? null, sheet: SHEET[type] })
        if (type === 'loan') loans.push({ name: row.name, member: member ?? null, details, touch: () => {} })
        continue
      }
      const changes: string[] = []
      const patch: Partial<Asset> = {}
      let up: WealthPlan['update'][number] | null = null
      const d = { ...hit.details }
      for (const c of cols) {
        if (c.k.startsWith('@') || details[c.k] === undefined || alike(d[c.k], details[c.k])) continue
        changes.push(`${c.h.replace(/ \(.*$/, '')}: ${show(c, d[c.k])} to ${show(c, details[c.k])}`)
        d[c.k] = details[c.k]
      }
      if (details.lat != null && (!alike(d.lat, details.lat) || !alike(d.lng, details.lng))) {
        d.lat = details.lat
        d.lng = details.lng
        changes.push('Map location')
      }
      if (!alike(hit.details?.outstanding, d.outstanding ?? '') && alike(hit.details?.outstanding_date, d.outstanding_date ?? '')) d.outstanding_date = today
      if (vals['@name'] && text(vals['@name']) !== hit.name) changes.push(`Name: ${hit.name} to ${(patch.name = text(vals['@name']))}`)
      if (vals['@value'] !== undefined && !alike(hit.value_override, vals['@value'])) changes.push(`Value: ${show({ kind: 'number' } as Column, hit.value_override)} to ${show({ kind: 'number' } as Column, (patch.value_override = vals['@value'] as number))}`)
      if (vals['@notes'] !== undefined && text(vals['@notes']) !== text(hit.notes)) {
        patch.notes = String(vals['@notes'])
        changes.push('Notes')
      }
      const was = hit.holder_id ? holders.find((h) => h.id === hit.holder_id)?.name.trim().toLowerCase() : null
      const moved = member !== undefined && (member?.toLowerCase() ?? null) !== was
      if (moved) changes.push(`Whose: ${member ?? JOINT}`)
      const save = () => {
        if (!up) plan.update.push((up = { asset: hit, patch, ...(moved ? { member } : {}), changes }))
        patch.details = d
      }
      if (changes.length) save()
      else plan.same++
      if (type === 'loan')
        loans.push({ id: hit.id, name: hit.name, member: member === undefined ? (was ?? null) : (member?.toLowerCase() ?? null), details: d, touch: (what) => {
          if (!changes.length) plan.same--
          changes.push(what)
          save()
        } })
    }
  }

  const lc = rows(wb, LOAN_CHANGES)
  if (lc) {
    plan.found = true
    for (const r of lc.rows) {
      const v: Record<string, string | number> = {}
      let bad = false
      for (const c of LOAN_COLS) {
        const cell = r.get(c.h)
        if (!cell) continue
        const x = c.k === 'to' && /present|now|today|current/i.test(text(cell.v)) ? null : read(c, cell)
        if (!x) continue
        if ('bad' in x) {
          plan.problems.push(`${LOAN_CHANGES} row ${r.n}, ${c.h}: ${x.bad}, row skipped`)
          bad = true
        } else v[c.k] = x.v
      }
      if (bad) continue
      let l = loans.find((x) => x.id && x.id === v.id) ?? loans.find((x) => x.name.toLowerCase() === text(v.name).toLowerCase() && (v.member == null || (x.member ?? JOINT).toLowerCase() === text(v.member).toLowerCase())) ?? loans.find((x) => x.name.toLowerCase() === text(v.name).toLowerCase())
      if (!l) {
        // the Loans sheet may have been left out: look in the app
        const a = assets.find((x) => x.type === 'loan' && (x.id === v.id || x.name.toLowerCase() === text(v.name).toLowerCase()))
        if (a && !taken.has(a.id)) {
          taken.add(a.id)
          const d = { ...a.details }
          let up: WealthPlan['update'][number] | null = null
          l = { id: a.id, name: a.name, member: null, details: d, touch: (what) => {
            if (!up) plan.update.push((up = { asset: a, patch: { details: d }, changes: [] }))
            up.changes.push(what)
          } }
          loans.push(l)
        }
      }
      if (!l) plan.problems.push(`${LOAN_CHANGES} row ${r.n}: no loan named "${text(v.name)}", row skipped`)
      else if (!v.from) plan.problems.push(`${LOAN_CHANGES} row ${r.n}: date missing, row skipped`)
      else if (v.prepaid != null) {
        const list: Prepayment[] = l.details.prepayments ?? []
        // the same amount on the same date may really exist twice: count copies
        const copies = (a: Prepayment[]) => a.filter((p) => p.date === v.from && alike(p.amount, Number(v.prepaid))).length
        const seen = ((l as { seen?: Prepayment[] }).seen ??= [])
        seen.push({ date: String(v.from), amount: Number(v.prepaid) })
        if (copies(seen) > copies(list)) {
          l.details.prepayments = [...list, { date: String(v.from), amount: Number(v.prepaid) }].sort((a, b) => a.date.localeCompare(b.date))
          l.touch(`Prepaid ₹${Number(v.prepaid).toLocaleString('en-IN')} on ${fmtDate(String(v.from))}`)
        }
      } else if (v.rate == null && v.emi == null) plan.problems.push(`${LOAN_CHANGES} row ${r.n}: fill the rate, the EMI or a prepayment, row skipped`)
      else if (v.to && v.to < v.from) plan.problems.push(`${LOAN_CHANGES} row ${r.n}: "To" is before "From", row skipped`)
      else {
        const list: LoanChange[] = l.details.changes ?? []
        const c: LoanChange = { from: String(v.from), to: v.to ? String(v.to) : null, rate: v.rate == null ? null : Number(v.rate), emi: v.emi == null ? null : Number(v.emi) }
        const old = list.find((x) => x.from === c.from)
        const eq = (a?: number | null, b?: number | null) => (a ?? null) === (b ?? null)
        if (old && eq(old.rate, c.rate) && eq(old.emi, c.emi) && (old.to ?? null) === c.to) continue
        l.details.changes = addChange(list.filter((x) => x !== old), c)
        l.touch(`From ${fmtDate(c.from)}:${c.rate != null ? ` ${c.rate}%` : ''}${c.emi != null ? ` EMI ₹${c.emi.toLocaleString('en-IN')}` : ''}`)
      }
    }
  }
  return plan
}
