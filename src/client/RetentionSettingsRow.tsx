import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SettingsScope } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import {
  RETENTION_PRESETS,
  retentionInputToHours,
  type RetentionSettings,
  type RetentionUnit,
} from './retention-settings.ts'
import styles from './RetentionSettingsRow.module.css'

type T = TranslateNS<'dsh.trace'>

export interface RetentionSettingsRowInjected {
  readonly scope: SettingsScope<RetentionSettings>
}

export type RetentionSettingsRowProps = PropsRuntime<'settings.general.item'>
  & PropsLocale<'dsh.trace'> & RetentionSettingsRowInjected

function presetLabel(hours: number, t: T): string {
  if (hours === 24) return t('settings.retention24h')
  if (hours === 72) return t('settings.retention3d')
  return t('settings.retention7d')
}

export function RetentionSettingsRow({ scope, t }: RetentionSettingsRowProps): ReactNode {
  const snapshot = useSyncExternalStore(
    listener => scope.subscribe(listener),
    () => scope.getSnapshot(),
  )
  const current = snapshot.value?.retentionHours
  const [custom, setCustom] = useState('')
  const [unit, setUnit] = useState<RetentionUnit>('hours')
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<string>()
  const [touched, setTouched] = useState(false)
  const customHours = retentionInputToHours(custom, unit)
  const busy = saving || snapshot.status === 'loading'

  useEffect(() => {
    if (current === undefined || RETENTION_PRESETS.includes(current as typeof RETENTION_PRESETS[number])) return
    setCustom(String(current))
    setUnit('hours')
  }, [current])

  if (snapshot.status === 'unavailable') return null

  const save = async (hours: number): Promise<void> => {
    if (!snapshot.writable || saving || hours === current) return
    setSaving(true)
    setFailure(undefined)
    try {
      await scope.set('retentionHours', hours)
      setTouched(false)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className={styles.row}>
      <div className={styles.rowText}>
        <div className={styles.title}>{t('settings.retentionTitle')}</div>
        <div className={styles.desc}>{t('settings.retentionDescription')}</div>
        {failure !== undefined && <div className={styles.error} role="alert">{failure}</div>}
      </div>
      <div className={styles.control}>
        <div className={styles.presets}>
          {RETENTION_PRESETS.map(hours => (
            <button
              key={hours}
              type="button"
              className={current === hours ? styles.selected : undefined}
              aria-pressed={current === hours}
              disabled={busy || !snapshot.writable}
              onClick={() => { void save(hours) }}
            >
              {presetLabel(hours, t)}
            </button>
          ))}
        </div>
        <div className={styles.custom}>
          <Input
            type="number"
            min="1"
            step="1"
            value={custom}
            placeholder={t('settings.retentionCustom')}
            aria-label={t('settings.retentionCustom')}
            disabled={busy || !snapshot.writable}
            onChange={(event) => {
              setCustom(event.target.value)
              setTouched(true)
            }}
          />
          <select
            value={unit}
            aria-label={t('settings.retentionUnit')}
            disabled={busy || !snapshot.writable}
            onChange={(event) => {
              setUnit(event.target.value as RetentionUnit)
              setTouched(true)
            }}
          >
            <option value="hours">{t('settings.retentionHours')}</option>
            <option value="days">{t('settings.retentionDays')}</option>
          </select>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !snapshot.writable || customHours === undefined || customHours === current}
            onClick={() => { if (customHours !== undefined) void save(customHours) }}
          >
            {saving ? t('settings.retentionSaving') : t('settings.retentionApply')}
          </Button>
        </div>
        {touched && customHours === undefined && <span className={styles.validation}>{t('settings.retentionInvalid')}</span>}
      </div>
    </div>
  )
}
