# Mohr beta checklist

Use a fresh test database and fictional accounts. Keep Google and Plaid off
for the manual ledger walkthrough. Record the commit, browser, viewport,
time zone and any differences from the expected results.

## Before review

- Run backend CI checks, including the full Django test suite on PostgreSQL.
  Run `python manage.py makemigrations --check --dry-run` in the backend environment.
- Run frontend lint, the full test suite and the production build.
  From the repository root run `node --test docs/research/payday.test.cjs`.
- Exercise a clean installation and an upgrade from the previous schema.
  Review both transactions migrations numbered 0004 and their 0005 merge.
  Existing future manual entries become plans using the UTC migration day.
  Verify their original dates, amounts and IDs and the resulting posted balances.
  Check the Plaid environment, continuation and recovery migrations even if linking stays off.
- Before a release, verify backups and restore on a separate database.
  An old app can count plans or refunds incorrectly. Avoid serving mixed
  versions and rehearse a compatible app and database rollback together.

## Manual ledger walkthrough

Use the same reporting month for the posted rows. Use a new test user for
each run. Repeat on desktop and on a narrow phone.

| Action | Expected outcome |
| --- | --- |
| Change the sample month, open Food and go back | The item amounts add up. Focus returns to Food. |
| Register, sign in and choose Add transaction | The form offers account and category setup. The ledger starts empty. |
| Enter a lunch for `5.5`. Add Checking at $200 and Food from the form | The draft survives setup. Saving shows $194.50 in Checking. |
| Budget $50 for Food for this month | Spending is $5.50 and $44.50 remains. |
| Search for lunch, download CSV and then clear the search | The CSV contains just the matching rows. A changed but unapplied search cannot export stale results. |
| Schedule $800 income for next month | A planned entry appears. Checking and this month’s income stay unchanged. |
| Post the plan with today’s actual date | Checking becomes $994.50 and income becomes $800. The row moves to this month in history and CSV. |
| Add a separate $2.25 credit, then mark it as a Food refund | Checking is $996.75. Spending is $3.25, Food has $46.75 left and net cash flow is $796.75. |
| Undo the refund classification | Income becomes $802.25. Spending returns to $5.50. Checking and net cash flow stay unchanged. |
| Move one of several entries into the preceding month | Each month appears once with its own subtotal. Reloading preserves order. |
| Switch to a second test user | No earlier user’s data appears in the dashboard, ledger, search, suggestions or exports. |

## Interface and imports

- Test the dashboard, ledger, budgets, cash flow, accounts, categories and
  connections at 320, 390, 900 and 1440 CSS pixels. Check keyboard order,
  visible focus, reduced motion, long names, 44px targets and loading failures.
  Test Escape and the brand link while the mobile menu is open.
- Check local midnight and the December rollover across time zones. Keep
  manually selected months intact. Verify a valid 100-character name containing
  an emoji in forms and reports.
- Use simulated bank events to test duplicate sync, refunds, a direction
  correction and replacement of a pending purchase. Preserve compatible
  user edits and never overwrite a newer posted edit on replay.

## Before inviting people

1. Review the focused changes and CI results. Verify a physical phone and
   screen reader. Check the deployment on an isolated test instance.
2. Use the [study guide](research/README.md) with consenting participants.
   Keep the spending estimate out of the product until their findings support it.
3. Follow [Google acceptance](google-sign-in.md) with an authorized test client.
   Test cancellation, email collisions, explicit linking and safe return paths.
4. Keep [bank acceptance](plaid-production-pilot.md) owner-only. Obtain explicit
   consent before the real connection. Review recovery and disconnect behavior
   before considering any wider rollout.
