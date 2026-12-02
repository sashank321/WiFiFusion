import { APP_NAME } from '@shared/branding'
import { Check, X } from 'lucide-react'
import { useState } from 'react'
import { useAppStore } from '../store/useAppStore'
import { Button } from './ui/button'
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from './ui/dialog'
import { Switch } from './ui/switch'

const REPORT_CONTENTS = [
  { sent: true, text: 'App version and system' },
  { sent: true, text: 'What went wrong' },
  { sent: false, text: 'Your links, files or downloads' },
  { sent: false, text: 'Your networks or passwords' }
]

function ReportingPreference({
  checked,
  disabled,
  change
}: {
  checked: boolean
  disabled: boolean
  change: (checked: boolean) => void
}): React.JSX.Element {
  const availability = window.wifianalyzer.initialState.reportingAvailability
  const forcedOff = availability === 'do-not-track'
  return (
    <section className="grid gap-2">
      <label className="flex items-center justify-between gap-3 font-medium">
        Send crash reports
        <Switch
          checked={!forcedOff && checked}
          disabled={forcedOff || disabled}
          onCheckedChange={change}
        />
      </label>
      <p className="text-sm text-muted-foreground">
        {forcedOff
          ? 'Your DO_NOT_TRACK setting has turned crash reports off.'
          : availability === 'unconfigured'
            ? 'Sentry isn’t set up in this build. Set SENTRY_DSN when packaging the app to send reports.'
            : 'If something goes wrong, the app can send a short report so it can be fixed. Your links, files and networks always stay private.'}
      </p>
      <details className="text-sm">
        <summary className="cursor-pointer font-medium">What’s sent</summary>
        <ul className="mt-2 grid gap-1">
          {REPORT_CONTENTS.map(({ sent, text }) => (
            <li key={text} className="flex items-center gap-2">
              {sent ? (
                <Check aria-label="Sent" className="size-4 text-muted-foreground" />
              ) : (
                <X aria-label="Never sent" className="size-4 text-muted-foreground" />
              )}
              {text}
            </li>
          ))}
        </ul>
        <p className="mt-2 text-muted-foreground">
          Reports go to Sentry. The app asks it not to keep your IP address.
        </p>
      </details>
    </section>
  )
}

async function saveChoice(choice: boolean): Promise<void> {
  await window.wifianalyzer.updateSettings({ v1ErrorReporting: choice })
  useAppStore.setState({ v1ErrorReporting: choice })
}

export function PrivacyPage(): React.JSX.Element {
  const checked = useAppStore((s) => s.v1ErrorReporting === true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)
  async function change(choice: boolean): Promise<void> {
    setSaving(true)
    setError(false)
    try {
      await saveChoice(choice)
    } catch {
      setError(true)
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="grid gap-3">
      <h2 className="font-semibold">Privacy</h2>
      <ReportingPreference
        checked={checked}
        disabled={saving}
        change={(choice) => void change(choice)}
      />
      {error && <p role="alert">Couldn’t save this preference. Try again.</p>}
    </div>
  )
}

export function WelcomeDialog(): React.JSX.Element {
  const availability = window.wifianalyzer.initialState.reportingAvailability
  const [choice, setChoice] = useState(availability !== 'do-not-track')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)

  async function finish(): Promise<void> {
    setSaving(true)
    setError(false)
    try {
      await saveChoice(choice)
    } catch {
      setError(true)
      setSaving(false)
    }
  }

  return (
    <Dialog open disablePointerDismissal>
      <DialogContent showCloseButton={false} className="max-h-[calc(100%-2rem)] overflow-y-auto">
        <DialogTitle>Welcome to {APP_NAME}</DialogTitle>
        <DialogDescription>Choose your crash report preference to get started.</DialogDescription>
        <ReportingPreference checked={choice} disabled={saving} change={setChoice} />
        {error && <p role="alert">Could not save your choice. Try again.</p>}
        <DialogFooter>
          <Button disabled={saving} onClick={() => void finish()}>
            Start downloading
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
