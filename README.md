# Mohr

Mohr helps you answer three questions about your money.

1. Where did my money go this month?
2. How much of each category budget is left?
3. What might be left in checking after expenses through payday?

## Project status

Choose **Try demo** on the home page or open [the public demo](https://mohr-mnws.onrender.com/demo).
Explore seven months of fictional activity without signing up. Add a $5 food
purchase and see how it changes your balance and remaining budget.

Demo edits live only in the current tab. **Reset demo** or refresh to start
over. **Exit demo** returns you to the home page. The demo cannot link banks
or copy entries into a real account.

To try the manual ledger with your own data, create an account, record a
purchase and compare spending with a monthly budget.

A monthly budget covers the categories you chose. The separate
[Safe to spend estimate](docs/planning.md) starts with one checking balance
and the payments you expect through payday. Review the dates and amounts
before relying on it. Mohr cannot see obligations you leave out.

## What to try

- Create checking and a category while entering your first purchase.
- Search notes and bank descriptions, combine filters and export the displayed rows.
- Save future entries as plans. Post them when the money actually moves.
- Open [Bills](https://mohr-mnws.onrender.com/demo/bills). Review the six
  Canopy Music charges, adjust the next date and save the subscription.
- In a fresh demo, enter a $56 expense today on Everyday checking with
  **Ridge Mobile** in the note. See it marked paid in Bills. Safe to spend
  stays at $932.82 because the expense replaces the reservation.
- In [Safe to spend](https://mohr-mnws.onrender.com/demo/safe-to-spend),
  select a day on the forecast to see which bills change your balance.
  Try a $1,000 purchase to see when checking falls below the cash cushion.
- Mark transfers and refunds so the dashboard, budgets and cash flow agree.
- [Download your data](docs/data-export.md) as JSON.

Password sign-in and manual entries work with external services disabled.
[Google sign-in](docs/google-sign-in.md) and the
[private bank pilot](docs/plaid-production-pilot.md) have separate acceptance
steps. See the [beta checklist](docs/beta-checklist.md) and [product plan](PLAN.md).

## Technology

### Backend

- Python 3.11
- Django 5.2 LTS
- Django REST Framework
- PostgreSQL

### Frontend

- React
- TypeScript
- Vite

### Engineering workflow

- GitHub issues and milestones
- One issue branch per change
- Conventional commits
- Automated tests before merge
- Pull requests with regular merge commits
- Stable `main`

## Core ownership rule

Every private financial record belongs to an authenticated user. API queries must always be scoped to that user, and object IDs alone never grant access.

```text
User
├── Accounts
│   └── Transactions
├── Categories
│   ├── Transactions
│   └── Monthly Budgets
└── Dashboard summaries
```

## Authentication API

Mohr uses Django server-side session authentication, not JWT. This fits a first-party browser frontend: the session cookie is HttpOnly, the server can revoke a session at any time, and no token has to be stored or refreshed in JavaScript. All authentication routes live under `/api/auth/`.

Successful responses return only the public user shape:

```json
{"id": 1, "email": "user@example.com"}
```

Password hashes, `is_staff`, and `is_superuser` are never returned.

| Method | Endpoint | Purpose | Success |
| --- | --- | --- | --- |
| `GET` | `/api/auth/csrf/` | Set the CSRF cookie before an unsafe request | `200` |
| `POST` | `/api/auth/register/` | Create a user from `email` and `password` | `201` with the public user shape |
| `POST` | `/api/auth/login/` | Start a session | `200` with the public user shape |
| `POST` | `/api/auth/logout/` | End the session | `204` with no body |
| `GET` | `/api/auth/me/` | Return the authenticated user | `200` with the public user shape |

Registration does not start a session; the user logs in afterward.

### Browser flow

1. `GET /api/auth/csrf/` to receive the `csrftoken` cookie.
2. Read the cookie value and send it as the `X-CSRFToken` header on `POST /api/auth/register/`, `POST /api/auth/login/`, and later authenticated unsafe requests.
3. On successful login, Django sends the session cookie. The browser sends it automatically on later requests.
4. `GET /api/auth/me/` restores the current user after a page reload.
5. `POST /api/auth/logout/` with the CSRF header ends the session and clears the session cookie.

Safe `GET` requests such as `/api/auth/csrf/` and `/api/auth/me/` do not require a CSRF token. Registration, login, and logout are CSRF protected. Same-origin requests include cookies automatically. If the frontend and backend run on different origins, three separate requirements apply, and none is configured yet:

1. Include credentials on requests (`credentials: "include"` with `fetch`, `withCredentials: true` with axios).
2. Allow the exact frontend origin in credentialed CORS.
3. List that origin in Django's `CSRF_TRUSTED_ORIGINS` so unsafe requests pass CSRF checks.

CORS alone does not make CSRF checks pass; `CSRF_TRUSTED_ORIGINS` is separate.

### Authentication errors

- Missing authentication returns JSON `401` with `{"detail": "Authentication credentials were not provided."}`.
- A failed login returns JSON `401` with `{"detail": "Invalid email or password."}` for an unknown email, a wrong password, or an inactive user, so the response never reveals which part failed.
- Invalid registration or login input returns JSON `400` with field errors.
- A failed CSRF check returns JSON `403` with a generic detail. Internal failure reasons are not exposed.
- Unsupported methods return `405`.

## Accounts API

Accounts routes live under `/api/accounts/`. Every request must come from an authenticated session, and ownership always comes from that session, never from client input. An object ID never grants access: requesting another user's account returns `404`, the same as a missing ID, so the response never reveals whether another user owns that ID.

Every account response uses exactly this public shape:

```json
{
  "id": 1,
  "name": "Everyday Checking",
  "account_type": "checking",
  "opening_balance": "100.00",
  "current_balance": "100.00",
  "is_archived": false,
  "created_at": "2026-09-11T14:52:48.008850Z",
  "updated_at": "2026-09-11T14:52:48.008850Z"
}
```

`opening_balance` is always a JSON string with exactly two decimal places, so money values never lose precision. It may be positive, zero, or negative; a negative opening balance means the account started in debt, such as a credit card balance owed. `account_type` is one of `checking`, `savings`, `cash`, or `credit_card`.

`current_balance` is a read-only JSON string with exactly two decimal places. Mohr adds posted inflows and subtracts posted outflows from the opening balance. Manual plans have no effect until confirmed. Historical posted transactions continue to count after their linked account or category is archived. Balance changes appear in the next account response.

| Method | Endpoint | Purpose | Success |
| --- | --- | --- | --- |
| `GET` | `/api/accounts/` | List the authenticated user's accounts in creation order, including archived ones | `200` with a JSON array |
| `POST` | `/api/accounts/` | Create an account owned by the authenticated user | `201` with the account |
| `GET` | `/api/accounts/<id>/` | Retrieve one owned account, archived or not | `200` with the account |
| `PATCH` | `/api/accounts/<id>/` | Partially update an owned account | `200` with the account |
| `DELETE` | `/api/accounts/<id>/` | Archive an owned account | `204` with no body |

Only `name`, `account_type`, and `opening_balance` are writable. `id`, `current_balance`, `is_archived`, `created_at`, and `updated_at` are read-only: values sent for them are ignored. `PATCH` changes only the fields included in the request and leaves omitted fields unchanged. There is no full `PUT` update.

`DELETE` never removes a row. It sets `is_archived` to `true` and preserves the account, its owner, and its data so historical transactions can still reference it. Archived accounts remain visible in list and retrieve responses. Repeated `DELETE` is idempotent and returns `204` again.

Every endpoint requires an authenticated session, and unauthenticated requests return `401` before method dispatch. Authenticated clients may use only the methods listed above; unsupported methods return `405`. `POST`, `PATCH`, and `DELETE` additionally require the CSRF token from `/api/auth/csrf/`, sent as the `X-CSRFToken` header, and a failed CSRF check returns `403`.

## Categories API

Categories routes live under `/api/categories/`. Every request must come from an authenticated session, and ownership always comes from that session, never from client input. An object ID never grants access: requesting another user's category returns `404`, the same as a missing ID, so the response never reveals whether another user owns that ID.

Every category response uses exactly this public shape:

```json
{
  "id": 1,
  "name": "Salary",
  "category_type": "income",
  "is_archived": false,
  "created_at": "2026-09-11T16:08:00.000000Z",
  "updated_at": "2026-09-11T16:08:00.000000Z"
}
```

`category_type` is exactly one of `income` or `expense`. A category name is unique for the authenticated user within its type after surrounding whitespace is trimmed and letter case is ignored, so `Food` and ` food ` are the same name. The same name may be used for an income category and an expense category, different users may use the same name freely, and archived categories continue to reserve their names.

| Method | Endpoint | Purpose | Success |
| --- | --- | --- | --- |
| `GET` | `/api/categories/` | List the authenticated user's categories in creation order, including archived ones | `200` with a JSON array |
| `POST` | `/api/categories/` | Create a category owned by the authenticated user | `201` with the category |
| `GET` | `/api/categories/<id>/` | Retrieve one owned category, archived or not | `200` with the category |
| `PATCH` | `/api/categories/<id>/` | Rename an owned category | `200` with the category |
| `DELETE` | `/api/categories/<id>/` | Archive an owned category | `204` with no body |

`name` and `category_type` are writable when creating a category. After creation only `name` is writable; `category_type`, `id`, `is_archived`, `created_at`, and `updated_at` are read-only, and values sent for them are ignored. `PATCH` changes only the fields included in the request and leaves omitted fields unchanged. There is no full `PUT` update.

`DELETE` never removes a row. It sets `is_archived` to `true` and preserves the row, its owner, its name, its type, and its `created_at` so historical transactions can still reference it; `updated_at` records the archive operation. Archived categories remain visible in list and retrieve responses. Repeated `DELETE` is idempotent and returns `204` again.

Every endpoint requires an authenticated session, and unauthenticated requests return `401` before method dispatch. Authenticated clients may use only the methods listed above; unsupported methods return `405`. `POST`, `PATCH`, and `DELETE` additionally require the CSRF token from `/api/auth/csrf/`, sent as the `X-CSRFToken` header, and a failed CSRF check returns `403`.

## Transactions API

Transactions routes live under `/api/transactions/`. Every request must come from an authenticated session, and ownership always comes from that session, never from client input. An object ID never grants access: requesting another user's transaction returns `404`, the same as a missing ID, so the response never reveals whether another user owns that ID.

Every transaction response uses exactly this public shape:

```json
{
  "id": 1,
  "account": 1,
  "category": 1,
  "transaction_type": "expense",
  "amount": "12.50",
  "date": "2026-09-11",
  "note": "Groceries",
  "source": "manual",
  "provider_name": "",
  "is_planned": false,
  "is_pending": false,
  "is_pending_initial_import": false,
  "is_transfer": false,
  "refund_category": null,
  "created_at": "2026-09-11T14:52:48.008850Z",
  "updated_at": "2026-09-11T14:52:48.008850Z"
}
```

`account` and `category` are account and category IDs. `amount` is always a JSON string with exactly two decimal places, so money values never lose precision.

| Method | Endpoint | Purpose | Success |
| --- | --- | --- | --- |
| `GET` | `/api/transactions/` | List the authenticated user's transactions | `200` with a JSON array |
| `POST` | `/api/transactions/` | Create a transaction owned by the authenticated user | `201` with the transaction |
| `GET` | `/api/transactions/<id>/` | Retrieve one owned transaction | `200` with the transaction |
| `PATCH` | `/api/transactions/<id>/` | Partially update an owned transaction | `200` with the transaction |
| `DELETE` | `/api/transactions/<id>/` | Permanently delete an owned manual transaction | `204` with no body |

For manual entries, write `account`, `category`, `transaction_type`, `amount`, `date`, `note`, `is_planned`, `is_transfer`, and `refund_category`. The server controls IDs, timestamps, ownership and provider state. `user` is never returned. Use `PATCH` for partial updates. There is no full `PUT` update.

`amount` is a strictly positive decimal with a maximum of 12 digits in total and 2 decimal places. `transaction_type` is exactly one of `income` or `expense`, and it must match the linked category's type. `date` is required when creating a transaction and uses strict `YYYY-MM-DD` format. `note` is optional, surrounding whitespace is trimmed, an omitted or whitespace-only note becomes an empty string, and `null` is rejected.

`account` and `category` IDs are owner-scoped: a foreign ID and a missing ID return the same field-level `400`, so the response never reveals whether another user owns that relation. New assignments to an archived account or archived category are rejected. Existing historical transactions remain readable after their account or category is archived, and unrelated scalar edits remain allowed; explicitly reassigning the archived relation is rejected.

Detail transaction lookups are owner-scoped: a foreign transaction ID and a missing transaction ID both return a generic `404`.

Deleting a manual transaction returns an empty `204` and leaves its account and category unchanged. A repeated delete returns `404`. Mohr rejects deletion of a bank transaction with `400`. On a bank entry you can edit your category and note, while the bank controls the account, amount, direction and date.

The collection is ordered by newest `date`, then newest `created_at`, then newest `id`. It returns a plain JSON array with no pagination.

The collection accepts the optional filters `account`, `category`, `transaction_type`, `start_date`, `end_date`, and `search`. Filters combine with `AND`. `search` is an optional trimmed, case-insensitive substring match against a transaction's `note` or imported `provider_name`, limited to 200 characters. Dates are strict `YYYY-MM-DD` values and are inclusive. Equal dates are allowed; a reversed range returns `400` under `end_date`. Archived owned account and category values may be used to find historical transactions. Invalid, foreign, or missing relation filter IDs return a privacy-safe field-level `400`. A valid filter with no matches returns `[]`. Unknown query params are ignored.

Every endpoint requires an authenticated session, and unauthenticated requests return `401` before method dispatch. Authenticated clients may use only the methods listed above; unsupported methods return `405`. `POST`, `PATCH`, and `DELETE` additionally require the CSRF token from `/api/auth/csrf/`, sent as the `X-CSRFToken` header, and a failed CSRF check returns `403`.

### Refunds

To mark a posted inflow as a refund, send `PATCH /api/transactions/<id>/` with `{"refund_category": 42}`, using one of your active expense category IDs. You can also set this field when creating a posted manual inflow. Send `{"refund_category": null}` to undo. A refund cannot also be a transfer or a plan. Clear the refund before moving it to a future date or clear it in the same request. Pending, removed, superseded and incomplete imports cannot be classified.

The amount stays positive. The original income `category` and `transaction_type` stay available for undo. The `category` filter uses the refund's expense category and the `transaction_type` filter uses its account direction. A refund reduces spending in the month it posts and never adds earned income. An $80 purchase and a $25 refund in the same month show $55 spent. A $25 refund in a later month with no purchases shows −$25 spent that month.

### CSV export

On Transactions, apply any search and filters, then choose **Export CSV**. Mohr creates `mohr-transactions.csv` from the rows on screen in their current order. The download makes no extra request. Keep the file private.

The UTF-8 file includes the date, type, USD amount, account, category, note, bank description and source. Amounts are positive. Use the type for direction. Check Planned, Pending, Transaction import pending, Account import pending and Transfer before totaling spending. Refund category identifies a credit that reduces spending. Category still shows its original classification.

Mohr quotes each cell and adds a tab before text a spreadsheet might interpret as a formula. Spreadsheet apps can reinterpret cells when opening or saving the file. Import free-text columns as text. The separate [JSON download](docs/data-export.md) preserves original notes, account names and category names. It omits bank descriptions.

### Planned manual transactions

- A future date on a new or edited manual entry automatically marks it as planned. The server checks the date in the request's `X-Mohr-Time-Zone` IANA time zone, defaulting to UTC. Send `{"is_planned": true}` to mark an earlier entry as planned.
- Plans remain visible in Transactions and the owner download. They stay out of balances, recent activity, income, spending, monthly budgets and Cash Flow. A due date passing or an edit to the plan never posts it automatically.
- To confirm a payment, send `PATCH /api/transactions/<id>/` with `{"is_planned": false}`. If it posted early, include its actual `date` in the same request. A future posting date returns `400` under `date`. Retrying confirmation of the same entry leaves totals unchanged. Use `DELETE` to cancel a plan.
- Bank transactions keep their separate pending status and reject changes to `is_planned`. If a linked bank imports the same payment, cancel the manual plan to avoid counting it twice.
- At upgrade, migration `0004_transaction_is_planned` marks existing manual entries later than the UTC migration day as plans. Older records lack a recorded reporting zone. The migration preserves transaction IDs, dates, amounts, timestamps and provider rows. Review any entries around local midnight.

## Monthly Budgets API

Budgets routes live under `/api/budgets/`. Every request must come from an authenticated session, and ownership always comes from that session, never from client input. An object ID never grants access: requesting another user's budget returns `404`, the same as a missing ID, so the response never reveals whether another user owns that ID.

Every budget response uses exactly this public shape:

```json
{
  "id": 1,
  "category": 1,
  "month": "2026-09-01",
  "budgeted": "500.00",
  "spent": "25.50",
  "remaining": "474.50",
  "created_at": "2026-09-11T14:52:48.008850Z",
  "updated_at": "2026-09-11T14:52:48.008850Z"
}
```

`category` is a category ID. `month` uses strict `YYYY-MM-DD` format and must be the first day of the month. `budgeted` is always a JSON string with exactly two decimal places, so money values never lose precision. It is a strictly positive decimal with a maximum of 12 digits in total and 2 decimal places. The internal storage name `amount` is never exposed.

`spent` and `remaining` are read-only JSON strings with exactly two decimal places. Mohr calculates `spent` from posted spending minus confirmed refunds in the budget category and calendar month. Transfers have no effect. Refunds can make `spent` negative. `remaining` equals `budgeted` minus `spent` and can exceed the original budget or fall below zero. Transaction changes appear in the next budget response.

| Method | Endpoint | Purpose | Success |
| --- | --- | --- | --- |
| `GET` | `/api/budgets/` | List the authenticated user's budgets | `200` with a JSON array |
| `POST` | `/api/budgets/` | Create a budget owned by the authenticated user | `201` with the budget |
| `GET` | `/api/budgets/<id>/` | Retrieve one owned budget | `200` with the budget |
| `PATCH` | `/api/budgets/<id>/` | Partially update an owned budget | `200` with the budget |
| `DELETE` | `/api/budgets/<id>/` | Permanently delete an owned budget | `204` with no body |

Only `category`, `month`, and `budgeted` are writable. `id`, the owner, the internal `amount` alias, `spent`, `remaining`, `created_at`, and `updated_at` are server-controlled, and the owner is never returned. `PATCH` changes only the fields included in the request and leaves omitted fields unchanged. There is no full `PUT` update.

`category` IDs are owner-scoped: a foreign ID and a missing ID return the same field-level `400`, so the response never reveals whether another user owns that relation. New budgets require the authenticated user's own active expense category. The user's own income category and archived category are rejected. The owner is always derived from the session.

Only one budget exists per user, category, and month. A duplicate returns a controlled `400` under `non_field_errors`.

`PATCH` validates the effective final category and month after applying the partial change, so changing either field alone or both together can collide with an existing budget. Explicitly assigning an archived category, including resubmitting the budget's own archived category, is rejected. Edits that omit `category` remain allowed on an existing historical budget whose category was later archived. `PATCH` responses refetch `spent` and `remaining` so the returned calculations reflect the update.

Detail budget lookups are owner-scoped: a foreign budget ID and a missing budget ID both return a generic `404`.

`DELETE` permanently removes only the budget row and returns an empty `204`, leaving the user, category, and transactions unchanged. A repeated delete returns `404`. This differs from account and category archive behavior, which preserve the row.

The collection returns a plain JSON array with no pagination. It is ordered by newest `month` first, with deterministic ties, and includes historical budgets whose category was later archived.

Every endpoint requires an authenticated session, and unauthenticated requests return `401` before method dispatch. Authenticated clients may use only the methods listed above; unsupported methods return `405`. `POST`, `PATCH`, and `DELETE` additionally require the CSRF token from `/api/auth/csrf/`, sent as the `X-CSRFToken` header, and a failed CSRF check returns `403`.

## Dashboard Summary API

The browser reads its device’s IANA time zone (for example, `America/Chicago`)
and falls back to UTC if the browser cannot supply a valid zone. It sends
`X-Mohr-Time-Zone` on dashboard requests and manual transaction creates and
edits. Django reads the server clock in that zone. A missing header means UTC.
A blank or unknown zone returns HTTP 400 under `time_zone`. The server never
stores this setting or changes a transaction’s calendar date.

The dashboard response includes `X-Mohr-Reporting-Month` in `YYYY-MM` format. This
identifies the exact period behind the numbers even when a response arrives
after local midnight. The JSON fields remain unchanged.

Cash Flow opens on the device’s current month in the same zone. Budgets opens
with all months visible. **This month** selects the current month and pre-fills
the new budget form. A manually entered month takes precedence. Changing the
filter never shifts a transaction or budget into a different month.

The dashboard summary route is `GET /api/dashboard/summary/`. Every request must come from an authenticated session, and all values are calculated live from the authenticated user's own records; another user's data never affects the response.

The response uses exactly this shape:

```json
{
  "total_balance": "1420.50",
  "current_month_income": "2500.00",
  "current_month_expenses": "1579.50",
  "total_budgeted": "500.00",
  "remaining_budget": "424.75",
  "recent_transactions": []
}
```

| Method | Endpoint | Purpose | Success |
| --- | --- | --- | --- |
| `GET` | `/api/dashboard/summary/` | Read the authenticated user's dashboard summary | `200` with the summary object |

`total_balance` adds the posted balances of active accounts. It excludes planned
entries and archived accounts. `current_month_income` and
`current_month_expenses` cover the reporting month in the request's time zone.
Both exclude transfers and plans. Confirmed refunds reduce spending in their
posting month. Posted history linked to archived accounts and categories
still counts toward these monthly figures.

`total_budgeted` sums the user's budgets for the current month, including budgets whose categories were later archived. `remaining_budget` sums their live remaining amounts using the budgets API formula. Confirmed refunds reduce spending in the month they post. Overspending can make `remaining_budget` negative.

`recent_transactions` contains at most the five newest posted transactions in the user's ledger, including transactions outside the current month and those linked to archived accounts or categories. It excludes unconfirmed plans. The owner is never exposed.

All five money fields are JSON strings with exactly two decimal places, so money values never lose precision. They are calculated with the same 30-digit derived capacity used by account balances and budget spent/remaining totals, safely exceeding a single stored 12-digit amount. A user with no financial data receives `"0.00"` for every money field and `[]` for `recent_transactions`.

The endpoint is read-only and never modifies data. Every request requires an authenticated session, and unauthenticated requests return `401` before method dispatch. Normal session authentication and CSRF checks happen before method dispatch: an authenticated unsafe request without a valid CSRF token returns the generic `403` JSON failure, and only after authentication and CSRF checks pass does an unsupported unsafe method reach dispatch and return `405`. After successful authentication and any required CSRF validation, unsupported methods return `405`. There are no query parameters.

Query efficiency is fixed and independent of data size: after authentication, the financial summary itself is produced by exactly four SQL queries regardless of how many accounts, budgets, or transactions the user owns. One annotated query derives active-account balances, one aggregate query sums current-month income and expenses, one annotated query computes current-month budget spent and remaining totals, and one query fetches the five recent transactions. The normal session and user authentication lookups that DRF performs for any authenticated request are separate and not part of that count.

## Repository history

Mohr began as an Express, TypeScript, and Prisma prototype. That work remains preserved in Git history and the `express-prototype-v0.1` tag for reference. The production direction is now Django REST Framework.

## Local development

### Prerequisites

- Python 3.11
- [uv](https://docs.astral.sh/uv/)
- PostgreSQL 16 or another version supported by Django 5.2

### Backend setup

From the repository root:

```bash
cd backend
uv sync
cp -n .env.example .env
```

Fill the blank values in `.env`. Generate a development secret with:

```bash
uv run python -c "from django.core.management.utils import get_random_secret_key; print(get_random_secret_key())"
```

Create the local PostgreSQL database if it does not exist, then apply migrations:

```bash
createdb mohr
uv run python manage.py migrate
```

Run the checks and automated tests:

```bash
uv run ruff check .
uv run ruff format --check .
uv run python manage.py check --database default
uv run python manage.py test
```

Start the development server:

```bash
uv run python manage.py runserver
```

Verify the health endpoint at `http://127.0.0.1:8000/api/health/`. A healthy backend returns:

```json
{"status": "ok"}
```

### Frontend setup

In a second terminal, start from the repository root. Vite proxies API
requests to Django on port 8000.

```bash
cd frontend
npm ci
npm run dev
```

Open the local address shown by Vite. For the release checks, run
`npm run lint`, `npm run test:run` and `npm run build` from `frontend/`.

## Deployment

The [public preview](https://mohr-mnws.onrender.com) and the private bank pilot
must stay separate. A local build does not change either service. Follow the
[deployment runbook](docs/deployment.md) for the Render and Neon setup,
verification and rollback. The [owner-only setup](docs/plaid-production-pilot.md)
uses a separate free service, a new Neon project and optional automatic sync.

## Contributing

Mohr currently follows a solo-founder workflow:

```text
Issue → issue-N branch → logical commits → pull request → checks → merge commit
```

Each feature must include tests for successful behavior, invalid input, authentication, ownership isolation, and database side effects where relevant.

## License

This project is available under the repository's MIT License.
