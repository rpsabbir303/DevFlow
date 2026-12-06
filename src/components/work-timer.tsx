'use client'
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { isDemoMode } from '@/lib/config'
import { elapsedSeconds } from '@/lib/timer'

type Timer = {
  task_id: string
  state: 'RUNNING' | 'PAUSED' | 'STOPPED'
  started_at: string
  segment_started_at: string | null
  accumulated_seconds: number
}
type Option = { id: string; label: string }

export function WorkTimer({
  initialTimer = undefined,
  initialServerTime,
  initialTasks,
}: {
  initialTimer?: Timer | null
  initialServerTime?: string
  initialTasks?: Option[]
} = {}) {
  const router = useRouter()
  const demo = isDemoMode()
  const hasInitialData = initialTasks !== undefined
  const [timer, setTimer] = useState<Timer | null>(initialTimer ?? null)
  const [tasks, setTasks] = useState<Option[]>(initialTasks ?? [])
  const [taskId, setTaskId] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [offsetMs, setOffsetMs] = useState(() => {
    if (!initialServerTime) return 0
    const parsed = Date.parse(initialServerTime)
    return Number.isNaN(parsed) ? 0 : parsed - Date.now()
  })
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (demo || hasInitialData) return
    let active = true
    Promise.all([
      fetch('/api/timer').then(async r => {
        const data = (await r.json().catch(() => ({}))) as { timer?: Timer | null; server_time?: string; error?: string }
        if (!r.ok) throw new Error(data.error || 'Could not load timer')
        return data
      }),
      fetch('/api/options?kind=time_entries').then(async r => {
        const data = (await r.json().catch(() => ({}))) as { task_id?: Option[]; error?: string }
        if (!r.ok) throw new Error(data.error || 'Could not load tasks')
        return data
      }),
    ])
      .then(([timerData, optionsData]) => {
        if (!active) return
        if (timerData.server_time) {
          const parsedServer = Date.parse(timerData.server_time)
          if (!Number.isNaN(parsedServer)) setOffsetMs(parsedServer - Date.now())
        }
        setTimer(timerData.timer || null)
        setTasks(optionsData.task_id || [])
        setNow(Date.now())
      })
      .catch(err => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to initialize timer')
      })
    return () => {
      active = false
    }
  }, [demo, hasInitialData])

  useEffect(() => {
    if (timer?.state !== 'RUNNING') return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [timer?.state])

  const seconds = elapsedSeconds(timer, now + offsetMs)
  const display = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60]
    .map(n => String(n).padStart(2, '0'))
    .join(':')
  const activeTaskLabel = timer ? tasks.find(t => t.id === timer.task_id)?.label : undefined

  async function act(action: 'START' | 'PAUSE' | 'RESUME' | 'STOP' | 'SAVE' | 'DISCARD') {
    if (action === 'DISCARD' && !window.confirm('Discard this timer without saving a time entry?')) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/timer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          task_id: action === 'START' ? taskId : undefined,
          notes: action === 'SAVE' ? notes : undefined,
        }),
      })
      const result = (await response.json().catch(() => ({}))) as {
        timer?: Timer | { saved?: boolean; discarded?: boolean }
        server_time?: string
        error?: string
      }
      if (!response.ok) throw new Error(result.error || 'Timer action failed')
      if (result.server_time) {
        const parsedServer = Date.parse(result.server_time)
        if (!Number.isNaN(parsedServer)) setOffsetMs(parsedServer - Date.now())
      }
      setTimer(result.timer && 'state' in result.timer ? result.timer : null)
      setNow(Date.now())
      toast.success(
        action === 'SAVE'
          ? 'Time entry saved'
          : action === 'DISCARD'
            ? 'Timer discarded'
            : `Timer ${action.toLowerCase()}`,
      )
      if (action === 'SAVE' || action === 'DISCARD') {
        setNotes('')
        setTaskId('')
        router.refresh()
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Timer action failed'
      setError(message)
      toast.error(message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card mb-6 max-w-3xl p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="font-bold">Automatic timer</h2>
          <p className="muted mt-1 text-sm">
            {activeTaskLabel
              ? `Tracking: ${activeTaskLabel} (Asia/Dhaka work date)`
              : 'Timer state and duration are persisted on the server.'}
          </p>
        </div>
        <span className="badge">{timer?.state || 'READY'}</span>
      </div>
      <div className="my-6 font-mono text-4xl font-bold tabular-nums">{display}</div>
      {!timer && (
        <div className="mb-5">
          <label className="label" htmlFor="timer-task">
            Assigned task
          </label>
          <select id="timer-task" className="input max-w-md" value={taskId} onChange={e => setTaskId(e.target.value)}>
            <option value="">{tasks.length === 0 ? 'No assigned tasks available' : 'Select task'}</option>
            {tasks.map(task => (
              <option key={task.id} value={task.id}>
                {task.label}
              </option>
            ))}
          </select>
        </div>
      )}
      {timer?.state === 'STOPPED' && (
        <div className="mb-5">
          <label className="label" htmlFor="timer-notes">
            Work notes
          </label>
          <textarea
            id="timer-notes"
            className="input max-w-xl"
            value={notes}
            onChange={e => setNotes(e.target.value)}
            placeholder="Describe what you worked on"
          />
        </div>
      )}
      {timer?.state === 'RUNNING' && seconds < 30 && (
        <p className="muted mb-3 text-xs">Minimum save duration is 30 seconds.</p>
      )}
      {timer?.state === 'STOPPED' && seconds < 30 && (
        <p role="alert" className="mb-3 rounded-lg bg-warning p-3 text-sm text-warning-foreground">
          Timers under 30 seconds cannot be saved as a time entry. Discard this timer to start a new session.
        </p>
      )}
      {error && (
        <p role="alert" className="mb-3 rounded-lg bg-destructive p-3 text-sm text-destructive-foreground">
          {error}
        </p>
      )}
      {demo && <p className="muted mb-3 text-sm">Timer actions are unavailable in demo mode.</p>}
      <div className="flex flex-wrap gap-2">
        {!timer && (
          <button
            type="button"
            disabled={busy || demo || !taskId}
            className="btn btn-primary disabled:opacity-50"
            onClick={() => act('START')}
          >
            Start
          </button>
        )}
        {timer?.state === 'RUNNING' && (
          <>
            <button type="button" disabled={busy} className="btn btn-secondary" onClick={() => act('PAUSE')}>
              Pause
            </button>
            <button type="button" disabled={busy} className="btn btn-secondary" onClick={() => act('STOP')}>
              Stop
            </button>
            <button type="button" disabled={busy} className="btn btn-danger" onClick={() => act('DISCARD')}>
              Discard
            </button>
          </>
        )}
        {timer?.state === 'PAUSED' && (
          <>
            <button type="button" disabled={busy} className="btn btn-primary" onClick={() => act('RESUME')}>
              Resume
            </button>
            <button type="button" disabled={busy} className="btn btn-secondary" onClick={() => act('STOP')}>
              Stop
            </button>
            <button type="button" disabled={busy} className="btn btn-danger" onClick={() => act('DISCARD')}>
              Discard
            </button>
          </>
        )}
        {timer?.state === 'STOPPED' && (
          <>
            <button
              type="button"
              disabled={busy || seconds < 30}
              className="btn btn-primary disabled:opacity-50"
              onClick={() => act('SAVE')}
            >
              Save time entry
            </button>
            <button type="button" disabled={busy} className="btn btn-danger" onClick={() => act('DISCARD')}>
              Discard
            </button>
          </>
        )}
      </div>
    </section>
  )
}
