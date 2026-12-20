import { Checkbox } from '@loom-studio/ui'
import styles from './permanent-delete-option.module.scss'

export type PermanentDeleteOptionProps = {
  checked: boolean
  disabled?: boolean
  label?: string
  onChange(checked: boolean): void
}

export function PermanentDeleteOption(props: PermanentDeleteOptionProps) {
  return (
    <label className={styles.option}>
      <Checkbox
        checked={props.checked}
        disabled={props.disabled}
        onChange={event => props.onChange(event.target.checked)}
      />
      <span>{props.label ?? '直接永久删除（跳过回收站，无法恢复）'}</span>
    </label>
  )
}
