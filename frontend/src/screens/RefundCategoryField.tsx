import type { Category } from '../api/categories'

interface RefundCategoryFieldProps {
  id: string
  categories: Category[]
  value: number | null
  onChange: (value: number | null) => void
  pending: boolean
  settled: boolean
  transfer: boolean
  errors?: readonly string[]
}

export default function RefundCategoryField({
  id,
  categories,
  value,
  onChange,
  pending,
  settled,
  transfer,
  errors,
}: RefundCategoryFieldProps) {
  const options = categories.filter(
    (category) => category.category_type === 'expense' && !category.is_archived,
  )
  const historic = value !== null && !options.some((option) => option.id === value)
  const historicName = categories.find((category) => category.id === value)?.name
  const invalid = Boolean(errors?.length)
  let hint = 'Choose an expense category to reduce spending in the month the refund posted.'
  if (!settled) {
    hint = 'Only settled payments can be marked as refunds.'
  } else if (transfer) {
    hint = 'Clear the transfer checkbox to mark a refund.'
  } else if (value !== null) {
    hint = 'This reduces spending in the month it posted. Choose “No refund” to restore income.'
  } else if (options.length === 0) {
    hint = 'Add an expense category to record a refund.'
  }
  return (
    <div className="form-field">
      <label htmlFor={id}>Refund category</label>
      <select
        id={id}
        className="select"
        name="refund_category"
        value={value ?? ''}
        onChange={(event) => {
          const selected = event.target.value
          if (selected === '') {
            onChange(null)
            return
          }
          const option = options.find((item) => String(item.id) === selected)
          if (option) onChange(option.id)
        }}
        disabled={pending || !settled || transfer || (options.length === 0 && value === null)}
        aria-invalid={invalid}
        aria-describedby={invalid ? `${id}-hint ${id}-error` : `${id}-hint`}
      >
        <option value="">No refund</option>
        {historic && (
          <option value={value} disabled>
            {historicName ? `${historicName} (archived)` : `Category #${value}`}
          </option>
        )}
        {options.map((category) => (
          <option key={category.id} value={category.id}>{category.name}</option>
        ))}
      </select>
      <p id={`${id}-hint`} className="field-hint">{hint}</p>
      {invalid && (
        <ul id={`${id}-error`} className="field-errors">
          {errors?.map((message) => <li key={message}>{message}</li>)}
        </ul>
      )}
    </div>
  )
}
