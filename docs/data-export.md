# Owner data export

Choose **Download data** to save a JSON copy of your records. The file can
include account names, transaction notes, smart rules, bills, subscriptions and
your payday plan. Keep it private.

## Request contract

`GET /api/auth/export/` requires a signed-in Django session. The request
only reads the current owner's records and requires no CSRF token. Without
a session, the server returns `401` with
`{"detail": "Authentication credentials were not provided."}`. Requests to
modify data return `405`.

## Response contract

The server returns one JSON object with these headers.

- `Content-Type: application/json`
- `Content-Disposition: attachment; filename="mohr-export-v3.json"`
- `Cache-Control: no-store`

A new account receives this file.

```json
{
  "schema_version": 3,
  "accounts": [],
  "categories": [],
  "transactions": [],
  "monthly_budgets": [],
  "bills": [],
  "spend_plan": null,
  "merchant_rules": []
}
```

Version 3 adds `merchant_rules` for [smart rules](smart-rules.md).
Version 2 kept the four collections from version 1 and added `bills` and
`spend_plan`. Files saved with version 1 omit both planning fields. Collections
use ascending `id` order. Money fields use exact decimal strings such as
`"100.00"`. Dates use ISO format.

## Field allowlists

Every collection uses an explicit allowlist. New model fields are never
exported until this document and the allowlist are deliberately updated.

### `accounts`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | integer | |
| `name` | string | |
| `account_type` | string | `checking`, `savings`, `cash`, `credit_card` |
| `opening_balance` | decimal string | exact, never a float |
| `is_archived` | boolean | archived rows are included |
| `created_at` | ISO datetime | |
| `updated_at` | ISO datetime | |

### `categories`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | integer | |
| `name` | string | |
| `category_type` | string | `income` or `expense` |
| `is_archived` | boolean | archived rows are included |
| `created_at` | ISO datetime | |
| `updated_at` | ISO datetime | |

### `transactions`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | integer | |
| `account_id` | integer or null | null when the related account is not owned by the exporter |
| `category_id` | integer or null | null when the related category is not owned by the exporter |
| `transaction_type` | string | `income` or `expense` |
| `amount` | decimal string | exact, never a float |
| `date` | ISO date | |
| `note` | string | may be empty |
| `source` | string | `manual` or `plaid` |
| `is_planned` | boolean | an unconfirmed manual entry, excluded from posted totals |
| `is_pending` | boolean | audit state, included |
| `is_provider_removed` | boolean | audit state, included |
| `is_superseded` | boolean | audit state, included |
| `superseded_by_id` | integer or null | null when the superseding row is not owned by the exporter |
| `category_customized` | boolean | |
| `note_customized` | boolean | |
| `is_transfer` | boolean | |
| `refund_category_id` | integer or null | owned expense category for a confirmed refund, null otherwise. The original income category remains in `category_id`. |
| `created_at` | ISO datetime | |
| `updated_at` | ISO datetime | |

### `monthly_budgets`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | integer | |
| `category_id` | integer or null | null when the related category is not owned by the exporter |
| `month` | ISO date | stored as the first day of the month |
| `amount` | decimal string | exact, never a float |
| `created_at` | ISO datetime | |
| `updated_at` | ISO datetime | |

### `bills`

This list includes paused schedules and schedules for archived accounts.

| Field | Type | Notes |
| --- | --- | --- |
| `id` | integer | |
| `account_id` | integer or null | null if the account belongs to another user |
| `name` | string | |
| `kind` | string | `bill` or `subscription` |
| `amount` | decimal string | amount per occurrence |
| `frequency` | string | `weekly`, `biweekly`, `monthly`, `quarterly` or `yearly` |
| `start_date` | ISO date | first scheduled date |
| `next_index` | integer | number of intervals from the first date to the next payment |
| `paused` | boolean | |
| `created_at` | ISO datetime | |
| `updated_at` | ISO datetime | |

### `spend_plan`

The file contains the saved inputs for one plan, or `null` if there is no
plan. The estimate changes with account activity, so the download omits it.

| Field | Type | Notes |
| --- | --- | --- |
| `id` | integer | |
| `account_id` | integer or null | null if the account belongs to another user |
| `payday` | ISO date | expected payday |
| `essentials` | decimal string | remaining essential expenses |
| `other` | decimal string | other commitments |
| `cushion` | decimal string | amount to keep in checking |
| `created_at` | ISO datetime | |
| `updated_at` | ISO datetime | |

### `merchant_rules`

| Field | Type | Notes |
| --- | --- | --- |
| `id` | integer | |
| `merchant` | string | bank description the owner saved as a rule |
| `transaction_type` | string | `income` or `expense` |
| `category_id` | integer or null | owner's target category |
| `enabled` | boolean | paused rules are included |
| `created_at` | ISO datetime | |
| `updated_at` | ISO datetime | |

## Exclusions

The download excludes the following data.

- Password hashes and every Django authentication field.
- Session cookies, session keys, and CSRF material.
- Plaid access tokens, token ciphertext, and encryption key IDs.
- Plaid `item_id`, `plaid_account_id`, `plaid_transaction_id`, and
  `plaid_pending_transaction_id`.
- The Plaid `connection` relation.
- Raw transaction `provider_name` and other provider payload fields. When
  you explicitly save a rule, its merchant text appears in `merchant_rules`.
  The normalized key used for matching is excluded.
- Suggested payments, dismissal choices and merchant lookup keys. Saved
  schedules appear in `bills` whether entered manually or confirmed from a suggestion.
- Calculated payment matches, corrections and internal posting timestamps.
  The schedule's saved index reflects manual changes. Mohr calculates the
  next unpaid date from that index and posted expenses when the plan loads.
- Any row, ID, name, email, or note belonging to another user.

## Owner isolation and malformed relations

Each query filters by `user=request.user`. If an owned record points to another
user's account, category or transaction, the download keeps the record and
sets that reference to `null`. This applies to `account_id`, `category_id`,
`refund_category_id` and `superseded_by_id` across all collections and the
saved plan.

## Limitations and scale

- The whole dataset is loaded and serialized **in memory** into one response.
  There is no streaming, pagination, or compression, and the download is not
  size-bounded.
- The current single-process Render Free preview runs one Gunicorn worker, so
  a large export occupies that worker for the length of the request and
  competes with normal traffic.
- This is adequate only for the current small preview dataset. It is not a
  claim of production readiness or beta-scale safety. Before a real-user beta,
  bound the export (streaming or chunking), measure response size and
  generation time, and add throttling if needed.
