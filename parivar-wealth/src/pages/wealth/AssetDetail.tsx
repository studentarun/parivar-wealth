import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useApp } from '../../app/state'
import { Badge, Btn, Card, Gain, inr, Note, Page } from '../../app/ui'
import { I, Icon } from '../../app/icons'
import { fileInfo, prepareUpload } from '../../app/photo'
import { ASSET_TYPES } from '../../core/assets'
import { fmtDate } from '../../core/dates'
import { LoanPanel } from './LoanPanel'
import { FIELDS, NOMINEE_FIELD, SHARE_FIELD } from './fields'
import { errText } from '../../data/store'

function Saved({ path, onDelete }: { path: string; onDelete?: () => void }) {
  const { store } = useApp()
  const { name, image } = fileInfo(path)
  const [url, setUrl] = useState<string | null>(null)
  const [state, setState] = useState<'ok' | 'gone' | 'noimg'>('ok')
  useEffect(() => {
    store.photoUrl(path).then(setUrl).catch(() => setState('gone'))
  }, [path, store])
  const open = async () => {
    // links expire after an hour: take a fresh one
    const w = window.open('', '_blank')
    try {
      const u = await store.photoUrl(path)
      if (w) w.location.href = u
      else location.href = u
    } catch {
      w?.close()
      setState('gone')
    }
  }
  return (
    <div className="overflow-hidden rounded-lg border border-slate-200">
      {state === 'gone' ? (
        <div className="flex h-28 items-center justify-center bg-rose-50 p-2 text-center text-xs text-rose-800">Not found in storage. Restore it from a backup.</div>
      ) : image && state === 'ok' ? (
        <button onClick={open} className="block w-full" aria-label={`Open ${name}`}>
          {url ? <img src={url} alt={name} onError={() => setState('noimg')} className="h-28 w-full object-cover" /> : <div className="h-28 w-full animate-pulse bg-slate-100" />}
        </button>
      ) : (
        <button onClick={open} className="flex h-28 w-full flex-col items-center justify-center gap-1 bg-slate-50 text-teal-700" aria-label={`Open ${name}`}>
          <Icon d={I.rules} className="h-8 w-8" />
          <span className="text-xs font-semibold">{(name.split('.').pop() ?? '').toUpperCase().slice(0, 5)}</span>
        </button>
      )}
      <div className="flex items-center gap-1 border-t border-slate-100 px-2 py-1">
        <span className="min-w-0 flex-1 truncate text-xs" title={name}>{name}</span>
        {onDelete && (
          <button onClick={onDelete} className="rounded px-1 text-xs text-rose-700 hover:bg-slate-100" aria-label={`Delete ${name}`}>
            Delete
          </button>
        )}
      </div>
    </div>
  )
}

export default function AssetDetail() {
  const { id } = useParams()
  const nav = useNavigate()
  const { d, db, holderName, can, store, reload, toast } = useApp()
  const fileRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState('')
  const [errors, setErrors] = useState<string[]>([])
  const x = d.assets.find((y) => y.a.id === id)
  const raw = db.assets.find((a) => a.id === id)
  if (!raw) return <Page title="Not found" back>This item no longer exists.</Page>
  const a = raw
  const v = x?.v
  const meta = ASSET_TYPES.find((t) => t.v === a.type)!
  const fields = [...FIELDS[a.type], SHARE_FIELD, NOMINEE_FIELD]
  const photos = a.photos ?? []

  const addFiles = async (list: FileList | null) => {
    if (!list?.length) return
    const files = Array.from(list)
    const paths: string[] = []
    const failed: string[] = []
    setErrors([])
    for (let i = 0; i < files.length; i++) {
      setBusy(`Uploading ${i + 1} of ${files.length}…`)
      try {
        const { blob, name } = await prepareUpload(files[i], store.mode === 'demo')
        paths.push(await store.uploadPhoto(blob, name))
      } catch (e) {
        failed.push(errText(e))
      }
    }
    try {
      if (paths.length) {
        await store.update('assets', a.id, { photos: [...photos, ...paths] })
        toast(`${paths.length} ${paths.length === 1 ? 'file' : 'files'} added`)
        await reload()
      }
    } catch (e) {
      failed.push(errText(e))
    }
    setErrors(failed)
    setBusy('')
    if (fileRef.current) fileRef.current.value = ''
  }
  const delFile = async (p: string) => {
    if (!confirm(`Delete "${fileInfo(p).name}"?`)) return
    try {
      await store.update('assets', a.id, { photos: photos.filter((x) => x !== p) })
      await store.removePhoto(p)
    } catch (e) {
      setErrors([errText(e)])
    }
    await reload()
  }
  const del = async () => {
    if (!confirm(`Delete "${a.name}"? Its photos and files are deleted too.`)) return
    for (const p of photos) await store.removePhoto(p).catch(() => {})
    await store.remove('assets', a.id)
    toast('Deleted')
    await reload()
    nav('/wealth', { replace: true })
  }

  return (
    <Page title={a.name} back actions={can('add') && <Link to={`/wealth/${a.id}/edit`}><Btn small variant="ghost">Edit</Btn></Link>}>
      <div className="flex flex-wrap gap-1.5">
        <Badge tone="teal">{a.holder_id ? holderName(a.holder_id) : 'Family / joint'}</Badge>
        <Badge>
          {meta.label}
        </Badge>
        {v && v.share < 1 && <Badge>{Math.round(v.share * 100)}% share</Badge>}
      </div>
      {v && (
        <Card>
          <div className="text-xs text-slate-500">{a.type === 'loan' ? 'Still owed' : a.type === 'insurance' ? 'Cover' : 'Worth today (estimate)'}</div>
          <div className={`num text-3xl font-semibold ${v.value < 0 ? 'text-rose-700' : ''}`}>{a.type === 'insurance' ? inr(Number(a.details.cover ?? 0)) : inr(Math.abs(v.value))}</div>
          {v.cost ? (
            <div className="text-sm">
              <Gain v={v.value - v.cost} base={v.cost} /> <span className="text-slate-500">vs {inr(v.cost)} paid</span>
            </div>
          ) : null}
          <ul className="mt-2 space-y-0.5 text-xs text-slate-600">
            {v.lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
          {v.future && (
            <div className="mt-2 text-sm">
              {a.type === 'fd' ? 'At maturity' : 'In 10 years'}: <b className="num">{inr(v.future.value)}</b> <span className="text-slate-500">({fmtDate(v.future.date)})</span>
            </div>
          )}
          {v.income && (
            <div className="mt-1 text-sm">
              Income: <b className="num">{inr(v.income.yearly)}</b> {v.income.label}
              {v.income.taxNote && <div className="text-xs text-slate-500">{v.income.taxNote}</div>}
            </div>
          )}
          {v.alerts.map((al) => (
            <div key={al.text} className="mt-2 rounded bg-amber-50 p-2 text-xs text-amber-900">
              {al.text}
            </div>
          ))}
          {v.taxNote && <div className="mt-3 text-xs text-slate-600">{v.taxNote}</div>}
        </Card>
      )}

      {a.type === 'loan' && <LoanPanel a={a} />}

      <Card
        title={`Photos & files (${photos.length})`}
        right={
          can('add') && (
            <>
              <input ref={fileRef} type="file" multiple className="hidden" onChange={(e) => addFiles(e.target.files)} />
              <Btn small onClick={() => fileRef.current?.click()} disabled={!!busy}>
                {busy || 'Add photo or file'}
              </Btn>
            </>
          )
        }
      >
        {errors.map((e) => (
          <Note key={e} tone="red" className="mb-3">Not added: {e}.</Note>
        ))}
        {photos.length ? (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {photos.map((p) => (
              <Saved key={p} path={p} onDelete={can('add') ? () => delFile(p) : undefined} />
            ))}
          </div>
        ) : (
          <p className="text-sm text-slate-500">Add a photo, PDF, Word or Excel file: the bill, registry or khatauni, FD receipt, loan statement or policy. Up to 15 MB each. Only the family can open them.</p>
        )}
      </Card>

      <Card title="Details">
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-sm">
          {fields
            .filter((f) => a.details[f.k] != null && a.details[f.k] !== '' && (!f.show || f.show(a.details)))
            .map((f) => (
              <div key={f.k} className="contents">
                <dt className="text-slate-500">{f.label}</dt>
                <dd>{f.kind === 'select' ? (f.options?.find((o) => o.v === String(a.details[f.k]))?.label ?? a.details[f.k]) : f.kind === 'date' ? fmtDate(a.details[f.k]) : f.kind === 'number' && !f.k.includes('year') && Number(a.details[f.k]) >= 1000 ? Number(a.details[f.k]).toLocaleString('en-IN') : String(a.details[f.k])}</dd>
              </div>
            ))}
          {a.details.lat != null && (
            <div className="contents">
              <dt className="text-slate-500">Location</dt>
              <dd>
                <a className="text-teal-700 underline" target="_blank" rel="noreferrer" href={`https://www.google.com/maps?q=${a.details.lat},${a.details.lng}`}>
                  Open in Google Maps
                </a>
              </dd>
            </div>
          )}
        </dl>
        {a.notes && <p className="mt-3 whitespace-pre-wrap text-sm text-slate-700">{a.notes}</p>}
      </Card>
      {can('delete') && (
        <button className="text-sm text-rose-700" onClick={del}>
          Delete this item
        </button>
      )}
    </Page>
  )
}
