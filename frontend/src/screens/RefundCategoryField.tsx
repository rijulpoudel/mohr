import type { Category } from '../api/categories'

interface RefundCategoryFieldProps {
  id: string
  categories: Category[]
  value: number | null
  onChange: (value: number | null) => void
  pending: boolean
  settled: boolean
  futureDate: boolean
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
  futureDate,
  transfer,
  errors,
}: RefundCategoryFieldProps) {
  const options = categories.filter(
    (category) => category.category_type === 'expense' && !category.is_archived,
  )
  const historic = value !== null && !options.some((option) => option.id === value)
  const historicName = categories.find((category) => category.id === value)?.name
  const invalid = Boolean(errors?.length)
  // A future draft may clear an existing refund before saving the plan.
  const disabled = pending || !settled || transfer ||
    (value === null && (futureDate || options.length === 0))
  let hint = 'Choose an expense category to reduce spending in the month the refund posted.'
  if (!settled) {
    hint = 'Only settled payments can be marked as refunds.'
  } else if (futureDate && value !== null) {
    hint = 'Choose “No refund” to make a plan, or enter the date the refund posted.'
  } else if (futureDate) {
    hint = 'You can record a refund once the plan is posted.'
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
          if (disabled) return
          const selected = event.target.value
          if (selected === '') {
            onChange(null)
            return
          }
          if (futureDate) return
          const option = options.find((item) => String(item.id) === selected)
          if (option) onChange(option.id)
        }}
        disabled={disabled}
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
          <option key={category.id} value={category.id} disabled={futureDate}>
            {category.name}
          </option>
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
