export function PlanBadge() {
  return (
    <span className="transactions-badge transactions-badge-planned">Planned</span>
  )
}

export function FuturePlanHint({ id }: { id: string }) {
  return (
    <p className="field-hint" id={id} role="status">
      This will be saved as a plan. It stays out of your balance and reports
      until you mark it as posted.
    </p>
  )
}

export function PlanPosting({
  id,
  canPost,
  checked,
  pending,
  onChange,
}: {
  id: string
  canPost: boolean
  checked: boolean
  pending: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <div className="plan-posting">
      <label>
        <input
          type="checkbox"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
          disabled={pending || !canPost}
          aria-describedby={id}
        />
        Mark as posted
      </label>
      <p id={id} className="field-hint">
        {canPost
          ? 'Confirm once the money has moved. If your bank already imported this transaction, delete the plan to avoid counting it twice.'
          : 'Wait until the planned date. If the money moved early, enter the actual posting date above.'}
      </p>
    </div>
  )
}
