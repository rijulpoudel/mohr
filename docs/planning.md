# Bills and payday planning

## Try it

Open [Bills](https://mohr-mnws.onrender.com/demo/bills) in the public demo.
Add a $20 monthly subscription due today on Everyday checking. In
[Safe to spend](https://mohr-mnws.onrender.com/demo/safe-to-spend), the estimate
drops from $932.82 to $912.82. Type 100 into the purchase preview. The amount
above the cushion drops to $812.82. The ledger still has 97 transactions.
Refresh to reset the demo.

## Recurring payments

Choose a bill or subscription, the account that pays it, the expected amount
and the next due date. Choose weekly, every two weeks, monthly, quarterly or
yearly. A January 31 monthly payment falls on the last day of February and
returns to March 31. The 30-day chart includes today and the following
29 calendar days. Past-due items stay in the list until you handle them.

The check mark advances the due date one occurrence. Use it after paying or
skipping a bill. Undo reverses that step. Pause stops future reservations.
Removing or pausing a subscription here has no effect on the merchant.
Mohr never moves money or posts a transaction when you change a schedule.
Record an actual payment in Transactions or check that your bank imported it.

## How to read the estimate

1. Select an active checking account. Check its posted balance against your
   records. Do not use a balance that already deducts pending holds as the
   starting balance.
2. Choose the next payday, from today through 366 days out. We include debits
   due on payday before the deposit. We exclude future income, borrowing limits,
   savings and all other accounts.
3. Review unpaid bills, subscriptions, pending debits and planned expenses.
   All outstanding holds count, even if a provider dates them later. We include
   overdue payments and each recurrence through payday. A transfer out also
   reduces cash. Posted payments are already reflected in checking. Mark a
   paid occurrence handled and reconcile any manual plans before confirming.
4. Match a pending or planned expense to the same payment if it appears twice.
   Equal amounts or matching names can trigger a review. Choose **Count
   separately** for unrelated charges. A match reserves the highest amount in
   the group once. Matches apply only to the current view.
5. Enter remaining essentials, other payments and a cash cushion. Include
   upcoming card payments from checking, even when the card is tracked
   separately. Include only amounts missing from the listed charges.
6. Confirm the balance and payment list. The app checks for changes before
   showing a personal estimate. Recheck after changes, switching tabs, a new
   reporting day or 15 minutes. The demo uses fictional values and opens
   directly on the example.

**Projected checking** equals posted checking minus the listed charges,
essentials and other payments. **Estimated spending room** equals projected
checking minus the cushion. The purchase preview subtracts its amount from
both values without saving it. A negative projected balance is a checking
shortfall. A positive balance below the cushion shows a cushion gap.

The estimate depends on the information you enter and the latest bank
import. Prices, timing and missing bills can change the outcome. The app
withholds the number for missing or ineligible accounts, unresolved
matches, an expired payday and incomplete or stale imports. A linked bank
needs a successful sync within 24 hours. This cutoff is an operating choice.
The [before-payday study](research/README.md) remains open.

## Data and release

The authenticated endpoint `GET /api/planning/` reads the owner's bills,
payday plan, account balances and outstanding debits in a consistent snapshot.
The app calculates in integer cents and uses local calendar dates. Session
authentication, CSRF protection and ownership checks apply to personal edits.

| Request | Effect |
| --- | --- |
| `POST /api/planning/bills/` | Add a schedule and its calendar anchor. |
| `PATCH /api/planning/bills/{id}/` | Change a schedule or its next occurrence index. |
| `DELETE /api/planning/bills/{id}/` | Remove the schedule. |
| `PUT /api/planning/plan/` | Save the selected checking account, payday, essentials, other payments and cushion. |
| `DELETE /api/planning/plan/` | Remove the plan only if the supplied account ID still matches. |

The [owner download](data-export.md) includes both record types. The public
demo handles requests in memory. The purchase preview and overlap choices
never enter the export.

The initial planning migration adds two tables and associated indexes and
constraints. It needs no data backfill. The existing container startup runs
migrations before serving requests. Verify both new pages and a guest's
401 response from the planning endpoint after deployment. To roll back the
UI, redeploy the previous app and retain the planning tables and user data.
