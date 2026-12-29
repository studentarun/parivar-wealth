import { useEffect, useState } from 'react'
import { useApp } from '../../app/state'
import { Btn, Card, FilePick, Note, Page } from '../../app/ui'
import { daysBetween, todayIST } from '../../core/dates'
import { applyRestore, backupName, makeBackup, parseBackup, planRestore, type BackupFile, type RestoreMode } from '../../data/backup'
import { errText } from '../../data/store'

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })

function download(f: File) {
  const url = URL.createObjectURL(f)
  const a = document.createElement('a')
  a.href = url
  a.download = f.name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}
const canShare = (f: File) => {
  try {
    return !!navigator.canShare?.({ files: [f] })
  } catch {
    return false
  }
}

export default function Backup() {
  const { db, store, me, reload, toast } = useApp()
  const [photos, setPhotos] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [last, setLast] = useState<string | null>(null)
  const [made, setMade] = useState<File | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [file, setFile] = useState<{ name: string; b: BackupFile; settings: Record<string, unknown> } | null>(null)
  const [mode, setMode] = useState<RestoreMode>('merge')
  const [result, setResult] = useState<string[] | null>(null)
  const nPhotos = db.assets.reduce((s, a) => s + (a.photos?.length ?? 0), 0)

  useEffect(() => {
    store.getSetting<{ at: string }>('last_backup').then((x) => setLast(x?.at ?? null))
  }, [store])

  if (me.role !== 'admin') return <Page title="Backup & restore" back>Only the admin can take or restore a backup.</Page>

  const build = async (withPhotos: boolean) => {
    const { file: b, missedPhotos } = await makeBackup(store, withPhotos, setBusy)
    return { f: new File([JSON.stringify(b)], backupName(), { type: 'application/json' }), missedPhotos }
  }
  const backup = async () => {
    setErr(null)
    setMade(null)
    try {
      const { f, missedPhotos } = await build(photos)
      download(f)
      setMade(f)
      if (missedPhotos) setErr(`${missedPhotos} photos could not be read and are not in this backup. Everything else is.`)
      const at = new Date().toISOString()
      setLast(at)
      await store.saveSetting('last_backup', { at }).catch(() => {})
    } catch (e) {
      setErr(`Backup not made: ${errText(e)}`)
    } finally {
      setBusy(null)
    }
  }
  const onFile = async (f: File) => {
    setErr(null)
    setFile(null)
    setResult(null)
    setBusy('Checking the file…')
    try {
      if (/\.(xlsx?|xlsm)$/i.test(f.name)) throw new Error('That is an Excel file. Use More, then Update from Excel.')
      if (/\.gpg$/i.test(f.name)) throw new Error('That is the encrypted GitHub backup, which is restored on a computer. Choose a parivar-wealth-backup file made on this page.')
      setFile({ name: f.name, b: parseBackup(await f.text()), settings: await store.allSettings() })
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(null)
    }
  }
  const plan = file ? planRestore(file.b, db, file.settings, mode) : null
  const nNew = plan ? plan.txns.length + plan.sips.length + plan.assets.length + plan.holders.length + plan.instruments.length : 0
  const nGone = plan ? plan.remove.txns.length + plan.remove.sips.length + plan.remove.assets.length : 0

  const restore = async () => {
    if (!file || !plan) return
    const hasData = db.txns.length + db.assets.length > 0
    if (mode === 'replace' && !confirm(`Make the app exactly like the backup of ${when(file.b.created_at)}?${nGone ? `\n\n${nGone} items added after that backup will be removed.` : ''}${hasData ? '\n\nA safety backup of the present data is downloaded first.' : ''}`)) return
    setErr(null)
    try {
      if (mode === 'replace' && hasData) {
        setBusy('Safety backup…')
        download((await build(false)).f)
      }
      const { warnings } = await applyRestore(store, file.b, plan, me, setBusy)
      setBusy('Checking…')
      await reload()
      setResult([mode === 'replace' ? 'The app now matches the backup.' : `${nNew} missing items were added. ${plan.already} were already here.`, ...warnings])
      setFile(null)
      toast('Restored')
    } catch (e) {
      setErr(`Restore stopped: ${errText(e)}. Your earlier data was not cleared. It is safe to run the same restore again.`)
      await reload()
    } finally {
      setBusy(null)
    }
  }

  const days = last ? daysBetween(last.slice(0, 10), todayIST()) : null
  return (
    <Page title="Backup & restore" back>
      {err && <Note tone="red">{err}</Note>}
      <Card title="Save a backup">
        <p className="text-sm text-slate-600">
          One file with everything: family members, funds, all entries, SIPs, other assets, tax rules, FIRE plan, price history and login permissions. Keep it in Google Drive or on a laptop.
        </p>
        <p className={`mt-2 text-sm ${days == null || days > 30 ? 'text-amber-800' : 'text-slate-600'}`}>
          {last ? `Last backup: ${when(last)}` : 'No backup taken from the app yet.'}
          {days != null && days > 30 ? '. Time for a new one.' : ''}
        </p>
        {nPhotos > 0 && (
          <label className="mt-3 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={photos} onChange={(e) => setPhotos(e.target.checked)} /> Include {nPhotos} {nPhotos === 1 ? 'photo' : 'photos'} (bigger file)
          </label>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <Btn disabled={!!busy} onClick={backup}>Download backup</Btn>
          {made && canShare(made) && (
            <Btn variant="ghost" onClick={() => navigator.share({ files: [made], title: made.name }).catch(() => {})}>Send to Drive or WhatsApp</Btn>
          )}
        </div>
        {made && !busy && (
          <Note tone="green" className="mt-3">
            Saved to Downloads as <b className="break-all">{made.name}</b> ({made.size > 1e6 ? `${(made.size / 1e6).toFixed(1)} MB` : `${Math.ceil(made.size / 1000)} KB`}).
          </Note>
        )}
        <p className="mt-3 text-xs text-slate-500">The file is not locked with a password and shows your family's finances, so don't share it. Login passwords are never included.</p>
      </Card>

      <Card title="Restore from a backup">
        <FilePick accept=".json,application/json,text/plain" onFile={onFile} disabled={!!busy} label={file ? 'Choose another file' : 'Choose backup file'} name={file?.name} />
        {file && plan && (
          <div className="mt-4 space-y-3 text-sm">
            <div className="rounded-md bg-slate-50 p-3">
              Backup of <b>{when(file.b.created_at)}</b>: {file.b.txns.length} entries, {file.b.sips.length} SIPs, {file.b.assets.length} other assets, {file.b.holders.length} family members
              {Object.keys(file.b.photos).length ? `, ${Object.keys(file.b.photos).length} photos` : ''}.
            </div>
            {(
              [
                ['merge', 'Add what is missing', `Keeps everything in the app and adds ${mode === 'merge' ? nNew : 'only'} missing items from the backup.`],
                ['replace', 'Replace everything', 'Makes the app exactly like the backup. Anything added later is removed.'],
              ] as const
            ).map(([v, t, sub]) => (
              <label key={v} className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 ${mode === v ? 'border-teal-700 bg-teal-50' : 'border-slate-200'}`}>
                <input type="radio" name="mode" className="mt-0.5" checked={mode === v} onChange={() => setMode(v)} />
                <span>
                  <b className="font-medium">{t}</b>
                  <span className="block text-slate-600">{sub}</span>
                </span>
              </label>
            ))}
            {mode === 'merge' && !nNew && !plan.settings.length ? (
              <Note tone="green">The app already has everything in this backup.</Note>
            ) : (
              <Btn variant={mode === 'replace' ? 'danger' : 'primary'} disabled={!!busy} onClick={restore}>
                {mode === 'replace' ? 'Replace with this backup' : 'Add missing items'}
              </Btn>
            )}
          </div>
        )}
        {result && (
          <Note tone="green" className="mt-3">
            {result.map((r) => (
              <div key={r}>{r}</div>
            ))}
          </Note>
        )}
      </Card>
      {busy && (
        <div role="status" className="fixed inset-x-0 bottom-20 z-50 mx-auto w-fit rounded-md bg-slate-900 px-4 py-2 text-sm text-white md:bottom-6">
          {busy}
        </div>
      )}
    </Page>
  )
}
