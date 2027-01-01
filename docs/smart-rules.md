# Transaction reviews and smart rules

Open a transaction to correct its category, add a note, or classify a posted
transfer or refund. For manual entries you can also change the account,
amount and date. Bank amounts, dates, account assignments and descriptions
stay under bank control. These edits affect Mohr's records only.

## Matching during bank sync

A rule starts with a posted bank entry and a category you choose. Enable
**Create a smart rule** before saving to remember that choice. The rule
uses the bank description even if you give this transaction a different
display note. It applies across your accounts in the same direction
(income or expense). Mohr ignores case and extra whitespace and preserves
punctuation, digits and store numbers. Generic descriptions such as
“Card payment” alone cannot start a rule.

The server runs these rules during the existing bank sync, including when
the phone is closed. On a sleeping free web service, the next sync waits
until the service wakes. There is no extra worker or external classifier.

- A new posting or a pending charge that posts can match. Initial imports,
  existing posted history, transfers and refunds are excluded.
- A posted replacement inherits eligible pending edits first. Your explicit
  category takes priority. A rule only fills an untouched default category.
- Pausing, changing or deleting a rule affects future matches. If you archive
  its category, the rule cannot apply until it has an active target.
- Suggestions on iPhone need a separate review. They do not create a rule
  or rewrite any history on their own.

## Signed-in API

Mutations use the existing session and CSRF protection. Send the exact
`updated_at` from the last read. On `409`, refresh and review again before
saving. A duplicate merchant and direction cannot replace a saved rule.

| Request | Body and result |
| --- | --- |
| `PATCH /api/transactions/{id}/review/` | Send `updated_at`, a `changes` object and boolean `remember`. Returns the transaction. The edit and optional rule creation succeed or fail together. |
| `GET /api/transactions/rules/` | Lists the owner's rules including paused rules. Each has `id`, `merchant`, `transaction_type`, `category`, `enabled` and `updated_at`. |
| `PATCH /api/transactions/rules/{id}/` | Send `updated_at` and a new `category` ID, `enabled` flag or both. Returns the updated rule. |
| `DELETE /api/transactions/rules/{id}/` | Send `updated_at` in the JSON body. Success returns `204`. |

Only changed fields belong in `changes`. Use an empty object with
`remember` set to true to save a rule for an already categorized entry.
The [owner export](data-export.md) includes the saved merchant description.
The database migration adds an empty table. No data backfill is needed.
