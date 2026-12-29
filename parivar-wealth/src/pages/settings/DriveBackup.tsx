import { createClient } from '@supabase/supabase-js'
import { useEffect, useState } from 'react'
import { useApp } from '../../app/state'
import { Btn, Card, Field, Note } from '../../app/ui'
import { DRIVE_FOLDER, driveScript, type DriveConfig } from '../../data/driveScript'
import { LiveStore } from '../../data/live'
import { errText } from '../../data/store'

export const PENDING_KEY = 'pw-drive-setup'
type Saved = { at: string; email: string; user_id: string }

const load = (): DriveConfig | null => {
  try {
    return JSON.parse(localStorage.getItem(PENDING_KEY) ?? 'null')
  } catch {
    return null
  }
}
const keep = (c: DriveConfig | null) => {
  try {
    if (c) localStorage.setItem(PENDING_KEY, JSON.stringify(c))
    else localStorage.removeItem(PENDING_KEY)
  } catch {
    /* only means a reload starts the setup again */
  }
}
const random = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (x) => 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789'[x % 54]).join('')
const alias = (mail: string) => {
  const [a, b] = mail.split('@')
  return b ? `${a.split('+')[0]}+pwbackup${random(4).toLowerCase()}@${b}` : ''
}

export function DriveBackup() {
  const { store, me, toast } = useApp()
  const [saved, setSaved] = useState<Saved | null>(null)
  const [cfg, setCfg] = useState<DriveConfig | null>(load)
  const [ready, setReady] = useState(false)
  const [open, setOpen] = useState(!!cfg)
  const [email, setEmail] = useState(() => alias(me.email ?? ''))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  useEffect(() => {
    store.getSetting<Saved>('drive_backup').then(setSaved)
  }, [store])

  if (!(store instanceof LiveStore))
    return (
      <Card title="Automatic backup to Google Drive">
        <p className="text-sm text-slate-600">Works in the family app. Demo data stays only in this browser.</p>
      </Card>
    )

  // a second connection, so the admin stays signed in
  const other = (c: DriveConfig) => createClient(c.url, c.key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'pw-backup-login' } })

  const finish = async (c: DriveConfig) => {
    const sb = other(c)
    const { data, error } = await sb.auth.signInWithPassword({ email: c.email, password: c.password })
    if (error) {
      if (/confirm/i.test(error.message)) throw new Error(`Open the mail sent to ${c.email} (it arrives in your normal inbox) and tap the link in it. Then press Continue`)
      throw error
    }
    const reg = await sb.rpc('register_me', { p_name: 'Automatic backup' })
    if (reg.error) throw reg.error
    const id = data.user.id
    await store.updateUser(id, { role: 'member', perms: { add: false, withdraw: false, delete: false, settings: false, holders: [] }, display_name: 'Automatic backup' })
    // prove that it can read
    const seen = await sb.from('holders').select('id', { count: 'exact', head: true })
    if (seen.error || !seen.count) throw new Error('The backup login could not read the data. Try once more')
    if (saved?.user_id && saved.user_id !== id) await store.removeUser(saved.user_id).catch(() => {})
    const s = { at: new Date().toISOString(), email: c.email, user_id: id }
    await store.saveSetting('drive_backup', s)
    setSaved(s)
    setReady(true)
  }
  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setErr('')
    try {
      await fn()
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }
  const start = () =>
    run(async () => {
      const c = { ...store.connection(), email: email.trim(), password: random(24) }
      const { data, error } = await other(c).auth.signUp({ email: c.email, password: c.password, options: { data: { name: 'Automatic backup' } } })
      if (error) throw error
      keep(c)
      setCfg(c)
      if (data.session) await finish(c)
    })
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(driveScript(cfg!))
      toast('Script copied')
    } catch {
      setErr('Copying is blocked in this browser. Select the text in the box and copy it')
    }
  }
  const done = () => {
    keep(null)
    setCfg(null)
    setReady(false)
    setOpen(false)
  }

  return (
    <Card title="Automatic backup to Google Drive">
      <p className="text-sm text-slate-600">
        Every night, all entries, wealth, photos and files are copied to a folder in your own Google Drive. It keeps 31 daily copies and one for every older month. It is free and runs even when your phone and laptop are off.
      </p>
      {saved && !open && <p className="mt-2 text-sm text-slate-600">Backup login made on {new Date(saved.at).toLocaleDateString('en-IN', { dateStyle: 'medium' })}. To see that copies are arriving, open the "{DRIVE_FOLDER}" folder in Google Drive.</p>}
      {err && <Note tone="red" className="mt-3">{err}.</Note>}
      {!open && <Btn className="mt-4" variant={saved ? 'ghost' : 'primary'} onClick={() => setOpen(true)}>{saved ? 'Set up again' : 'Set up'}</Btn>}

      {open && !cfg && (
        <div className="mt-4 space-y-3 text-sm">
          <p>First the app makes a separate login that can only <b className="font-medium">view</b> data. Google uses it at night, so your own password is never shared. Start this on a laptop, because the last steps are in Google's script editor.</p>
          <Field label="E-mail for the backup login" hint="Mail for this address reaches your normal Gmail inbox. For other mail services, enter an address of yours that isn't used in this app.">
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <div className="flex gap-2">
            <Btn disabled={busy || !email.includes('@')} onClick={start}>{busy ? 'Working…' : 'Make backup login'}</Btn>
            <Btn variant="ghost" onClick={() => setOpen(false)}>Cancel</Btn>
          </div>
        </div>
      )}

      {open && cfg && !ready && (
        <div className="mt-4 space-y-3 text-sm">
          <Note>
            If a mail arrives for <b className="break-all">{cfg.email}</b>, tap the link in it. Then come back here and press Continue.
          </Note>
          <div className="flex gap-2">
            <Btn disabled={busy} onClick={() => run(() => finish(cfg))}>{busy ? 'Checking…' : 'Continue'}</Btn>
            <Btn variant="ghost" onClick={done}>Start over</Btn>
          </div>
        </div>
      )}

      {open && cfg && ready && (
        <div className="mt-4 text-sm">
          <Note tone="green">The view-only login is ready. The rest is in Google, best done on a laptop.</Note>
          <ol className="mt-3 list-decimal space-y-2.5 pl-5">
            <li>
              Copy the script: <Btn small onClick={copy}>Copy script</Btn>
            </li>
            <li>
              Open <a className="text-teal-700 underline" href="https://script.google.com/create" target="_blank" rel="noreferrer">script.google.com/create</a>, signed in to the Google account whose Drive you want.
            </li>
            <li>Delete the few lines already there, paste the script and press the Save icon.</li>
            <li>
              In the list at the top choose <b className="font-medium">setup</b> and press <b className="font-medium">Run</b>.
            </li>
            <li>
              Google asks for permission. Choose your account. It says the app isn't verified, because it is your own script: tap Advanced, then "Go to Untitled project", then Allow.
            </li>
            <li>
              After about a minute the log says "Backup done", and Drive has a folder "{DRIVE_FOLDER}".
            </li>
          </ol>
          <textarea readOnly rows={5} aria-label="Script" className="mt-3 font-mono text-xs" value={driveScript(cfg)} onFocus={(e) => e.target.select()} />
          <p className="mt-2 text-xs text-slate-500">The script is shown only now, so finish these steps before closing. If a night's copy fails, Google sends you an e-mail.</p>
          <Btn className="mt-3" onClick={done}>I have done this</Btn>
        </div>
      )}
    </Card>
  )
}
