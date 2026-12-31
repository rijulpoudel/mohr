# Bills and payday planning

## Try it

Open [Bills](https://mohr-mnws.onrender.com/demo/bills) in the public demo.
Choose **Review** next to Canopy Music. Check the six monthly charges and
set the next date to today. Save the $12.99 subscription. In
[Safe to spend](https://mohr-mnws.onrender.com/demo/safe-to-spend), the estimate
drops from $932.82 to $919.83. The ledger still has 103 transactions.
Refresh to reset the demo, then try **Dismiss** and **Show dismissed**.

To try automatic matching, start with a fresh demo. In
[Transactions](https://mohr-mnws.onrender.com/demo/transactions), add a
$56 expense dated today on Everyday checking. Choose Housing and enter
**Ridge Mobile** in the note. Navigate to Bills in the same tab.

| What changed | Posted checking | Bills and charges | Safe to spend |
| --- | ---: | ---: | ---: |
| Before posting | $13,981.72 | $1,986.11 | $932.82 |
| After posting | $13,925.72 | $1,930.11 | $932.82 |
| After **Undo match** | $13,925.72 | $1,986.11 | $876.82 |
| After **Restore match** | $13,925.72 | $1,930.11 | $932.82 |

## Detected payments

Opening Bills checks the posted expenses already in Mohr. For a manual
entry, use a consistent merchant name in the note. For a bank charge, Mohr
uses the bank description when present. Detection ignores income, refunds,
transfers, future and planned entries, pending charges, incomplete imports,
removed or replaced records and archived accounts. It makes no bank calls.

The detector groups similar descriptions on one account, ignoring differences
such as capitalization and trailing card references. It looks for at least
three consecutive payments within two days of the same calendar schedule.
The largest charge in the run can be up to 10% above the smallest. A pattern
expires when its expected date is more than two days past. Variable utilities,
changed merchant names and infrequent charges can be missed. A regular purchase
can also look like a bill.

**Review** shows the actual charges and starts a draft with the latest price
and an estimated date. Check the name, type, price, frequency and next date
before saving. The draft stays on the account that paid the charges. If the
evidence changes while the draft is open, refresh and review again. A saved
schedule reserves cash under the same rules as one entered manually.

**Dismiss** hides a suggestion for that merchant on that account. Use
**Show dismissed** to restore it while the pattern still qualifies. The
same merchant on another account is independent. Paused bills stay tracked.
Deleting a confirmed schedule lets a matching pattern appear again.

## Recurring payments

Choose a bill or subscription, the account that pays it, the expected amount
and the next due date. Choose weekly, every two weeks, monthly, quarterly or
yearly. A January 31 monthly payment falls on the last day of February and
returns to March 31. The 30-day chart includes today and the following
29 calendar days. The list shows the first unpaid date on each schedule.

The check mark advances one open date manually. Use it to skip a date or
handle a payment Mohr couldn't match. Undo reverses that step. Pause stops future reservations.
Removing or pausing a subscription here has no effect on the merchant.
Mohr never moves money or posts a transaction when you change a schedule.
Record an actual payment in Transactions or check that your bank imported it.

## Matched payments

Bills, the dashboard and Safe to spend check for posted expenses when the
plan loads. A scheduled payment needs just one matching transaction. The
three-charge rule above is for suggesting a new schedule.

- Mohr checks the same account, the same amount to the cent and the same
  merchant after normalizing its name. A confirmed suggestion keeps its
  original merchant on that account even if you rename the bill.
- The transaction date can be up to two calendar days before or after the
  due date. An early payment must have posted after the schedule was created.
  This keeps evidence used to suggest a bill from paying the next cycle.
- A charge must identify exactly one occurrence and that occurrence must
  identify exactly one charge. A competing charge or duplicate schedule
  leaves the bill open. A late payment for one month never clears a
  different month. Pending holds, plans, transfers and refunds cannot
  mark bills paid.

The posted balance already includes the debit. Mohr removes the matching
reservation and shows the next unpaid date. Earlier missed dates stay open.
**Undo match** restores the reservation without touching the transaction.
**Restore match** accepts that pairing again. Each correction applies to
one bill, transaction and due date. If a charge is deleted, removed by
the bank or edited so it no longer qualifies, the open date returns
automatically unless you have since advanced or rescheduled the bill.

The matched list reflects the current schedule. When updating a price or
merchant, review any earlier unpaid date before changing the terms. The
Safe to spend summary shows matched charges from the past 30 days for the
selected account and dates due through payday.

## How to read the estimate

1. Select an active checking account. Check its posted balance against your
   records. Do not use a balance that already deducts pending holds as the
   starting balance.
2. Choose the next payday, from today through 366 days out. We include debits
   due on payday before the deposit. We exclude future income, borrowing limits,
   savings and all other accounts.
3. Review unpaid bills, subscriptions, pending debits and planned expenses.
   All outstanding holds count, even if a provider dates them later. We include
   unpaid dates through payday, including overdue items. A transfer out also
   reduces cash. Check the automatic matches and reconcile manual plans.
4. Match a pending or planned expense to the same payment if it appears twice.
   Equal amounts or matching names can trigger a review. Choose **Count
   separately** for unrelated charges. A match reserves the highest amount in
   the group once. These pending and planned choices apply only to the current view.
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

## Daily balance forecast

In [Safe to spend](https://mohr-mnws.onrender.com/demo/safe-to-spend),
tap the chart or use the arrow keys to see one day's opening balance,
charges and projected closing balance. **Today** and **Payday** jump to
the ends of the period. **Daily balances** shows the full list. A warning
takes you to the first day below the cash cushion or below zero.

The forecast starts with posted checking. Each day starts where the previous
day ended. It uses the same review, account and payment matches as the plan.

- Pending holds, overdue debits and undated other payments count today.
  A future bill or planned debit counts on its own date. A manually matched
  group counts once at its largest amount on the earliest applicable day.
- Essentials are split evenly over the remaining days, including today
  and payday. The first days get any extra cents. This is an assumption
  about daily spending. Actual spending can happen sooner or later.
- The cushion is a threshold. It stays in checking. No future income is
  assumed. The last closing balance equals **Projected checking**.
- A purchase preview deducts the hypothetical amount today and carries it
  through the remaining days. The saved plan, transactions and original
  estimate stay unchanged. Clear the amount to return to the saved plan.

In a fresh demo, the $360 for essentials amounts to $24 per day for 15 days.
Select the third day to see the $1,580 rent payment. On payday, the $72
Summit Fitness charge and $24 of essentials leave $10,932.82 before income.
A $1,000 purchase today would leave $9,932.82 on payday, $67.18 below the
$10,000 cushion. The demo resets on refresh.

## Data and release

The authenticated endpoint `GET /api/planning/` reads the owner's bills,
payday plan, account balances and outstanding debits in a consistent snapshot.
With `X-Mohr-Payments: 1`, the same snapshot includes `payments` and any
ignored matches. The client sends the reporting time zone. Matching uses
existing ledger data, with no new bank requests or writes on page load.
The app calculates in integer cents and uses local calendar dates. Session
authentication, CSRF protection and ownership checks apply to personal edits.

| Request | Effect |
| --- | --- |
| `GET /api/planning/history/` | Read eligible charges and review decisions for the current owner. |
| `POST /api/planning/dismissals/{transaction_id}/` | Dismiss the merchant on the selected charge's account. |
| `DELETE /api/planning/dismissals/{transaction_id}/` | Restore that merchant's suggestion. |
| `POST /api/planning/bills/` | Add a schedule and its calendar anchor. Supply `source_transaction` to confirm a suggestion in the same operation. |
| `PATCH /api/planning/bills/{id}/` | Change a schedule or its next occurrence index. |
| `DELETE /api/planning/bills/{id}/` | Remove the schedule. |
| `PUT /api/planning/bills/{id}/payments/{transaction_id}/` | Send `due_date` and `ignored` to undo or restore a current match. |
| `PUT /api/planning/plan/` | Save the selected checking account, payday, essentials, other payments and cushion. |
| `DELETE /api/planning/plan/` | Remove the plan only if the supplied account ID still matches. |

The [owner download](data-export.md) includes both record types. The public
demo handles requests in memory. The purchase preview and overlap choices
never enter the export.

Migration `planning.0002_bill_review` adds a review table with one decision
per account and merchant. It stores an account-specific digest of the
normalized description and an optional bill reference. It leaves existing
ledger rows untouched. Keep merchant normalization in `planning/history.py`
and `frontend/src/planning/detection.ts` aligned. A change to either rule
can affect existing decisions.

Migration `planning.0003_ignored_payment` records corrections.
`transactions.0006_posting_time` adds a nullable timestamp when an
existing plan or pending bank charge posts in place. Older entries use
creation time as a conservative fallback. Neither migration backfills
financial records or changes balances.

Container startup runs migrations before serving requests. Verify the demo
and a guest's 401 response from both planning reads after deployment. To roll
back the UI, redeploy the previous app and retain the planning tables and data.
