# Before payday · Facilitator guide

**Study status for [#68](https://github.com/rijulpoudel/mohr/issues/68)** — We have observed **0 of 5** people. There are no participant findings to rank. The separate [planning release](../planning.md) adds a user-reviewed estimate under #153. It has not been validated by this study. Keep the study example outside Mohr’s public pages and private accounts.

## Prepare a 15-minute session

1. Invite five adult students or early-career workers for separate sessions. Include people with regular and irregular pay dates if possible. One person counts once.
2. Prepare a fresh, disposable test user on a local copy of Mohr. Sign in before the session. Leave bank linking off and enter only fictional data. Check the phone and keyboard layout.
3. Open [payday.html](payday.html) locally in a separate browser tab. It needs JavaScript and works offline. Choose **Start over** before each session. Keep this tab hidden until the participant has described the existing dashboard.
4. Copy the blank note template to a private location **outside the repository**. Use a random session code. Keep names, account details, screenshots and recordings out of the study. Agree on a deletion date for notes before starting.

## Open with consent

> We’re testing Mohr. You can skip a question or stop anytime. Please use only the fictional details I give you. I’d like to write anonymous notes about what you try and where the screen is confusing. We’ll delete them after we summarize the sessions. Is that okay?

State the deletion date. Wait for an explicit yes before observing or taking notes. If someone declines, end the session. If they withdraw, discard their notes and exclude that session. Never ask them to show a banking app.

## Ask one question at a time

Listen to the first answer without hinting. Use “What led you to that?” to follow up. Mark any help you give.

### 1. Routine and current dashboard

- “Think of the last time you considered a purchase before payday. How did you decide?” Keep the discussion about their method. Skip names and personal amounts.
- “Imagine checking starts at $200. Set a $50 food budget this month and record a $5 lunch today.” Let them try. Time the first saved expense, including setup.
- “How much remains in checking?” Then ask, “How much is left for food?”
- “Which number, if any, would you use for a purchase today?” Follow with “What else would you check?” Ask how far ahead they would plan, which accounts count, and what they would do about upcoming bills and debt. Record spontaneous answers separately from prompted ones.

### 2. Separate fictional example

Switch to the study tab. Leave **Sep 4** selected, the ticket unchecked and **Aug 28** selected for the last update. Read the following.

> Today is August 28. Checking has a posted balance of $1,120. A separate $35 debit is pending. Rent of $700 is due September 1. A $120 card payment leaves checking September 6. Set aside $150 for food and transit for either pay date and keep a $100 cushion. Pay is expected on September 4.

- “What do these numbers mean to you?”
- “You’re considering a $90 concert ticket today. How would you use this screen to decide?” Let them try the ticket. Ask what they would expect to remain in checking.
- “Now imagine pay arrives September 8. What changes, if anything?” Keep the ticket selected. Ask how they reached their decision.
- “What if the balance was last checked August 24?” Have them change the update date. Ask what they would want to see next. Probe when an answer should be unknown, including a missing bill or incomplete activity.
- “What would make this useful the next time you face a similar decision?” Ask what they would change or leave out.

Thank the participant. Select **Start over**, sign out of the local test user and prepare a fresh test user for the next person.

## Facilitator answer key

The lunch leaves $195 in checking and $45 of the food budget. It is independent of the ticket example. With an Aug 28 balance, use these figures to interpret explanations.

| Pay arrives | Ticket | Card payment included | Projected checking before pay | Compared with the $100 cushion |
|---|---|---|---|---|
| Sep 4 | No | No | $235 | $135 above |
| Sep 4 | Yes | No | $145 | $45 above |
| Sep 8 | No | Yes | $115 | $15 above |
| Sep 8 | Yes | Yes | $25 | $75 below |

The September 6 payment explains the $120 change. The last case still has $25 in checking. A cushion shortfall differs from an overdraft. With the August 24 update, both projections pause in every scenario. A participant may reasonably choose to skip the ticket in either case. Score understanding, never the spending choice.

## Blank observation template

Copy this once per person. Leave any unobserved field blank.

| Observation | Anonymous notes |
|---|---|
| Session code, consent confirmed, first-time or repeat Mohr user | |
| Current method and planning horizon | |
| Time to first expense, obstacles and help given | |
| Questions asked during the task, paraphrased | |
| Interpretation of balance and budget | |
| Accounts, pending items, unpaid bills, card payments and essentials counted | |
| Explanation with ticket on Sep 4, unaided or prompted | |
| Explanation with ticket on Sep 8, unaided or prompted | |
| Reaction to old balance, when to show unknown | |
| Most consequential confusion and suggested change | |

## Proposed rules to test

- Start from one selected checking account and its last confirmed posted balance. Show its date and the expected payday. Exclude savings, borrowing limits, upcoming deposits and unconfirmed reimbursements.
- Cover the period through the next expected deposit. Count outstanding bills due on payday before the deposit unless the order is confirmed. Reserve pending debits, unpaid bills, card payments, remaining essentials and the selected cushion exactly once. Match holds and posted payments against any amount already reserved.
- Show the projected checking balance separately from the amount above or below the cushion. Keep the sign visible if checking itself would go negative. Name the projected cash shortfall. A purchase preview never writes a transaction.
- Label the result as an estimate. List included dates and amounts. Pause the number when source data is stale, an import is incomplete, an obligation may be counted twice or a required input is missing. Name the missing information and how to correct it. The two sample update dates do not establish a production freshness limit.

## Review the evidence

Report the actual number of consented observations and reasons for any missing tasks. Rank only observed problems, first by consequence (misleading cash decision, blocked task, extra effort), then by how many distinct people encountered them. Keep only aggregate counts and paraphrased themes in the issue.

**Proposed threshold to test another prototype.** At least four of five explain both ticket outcomes and recognize the stale balance without help. If anyone treats the amount as guaranteed cash, revise and retest. If the group expects a different horizon, test that horizon. With fewer than five sessions, record the actual sample and keep the decision on hold. Meeting the threshold supports further testing only. Production needs a separate decision after reviewing the evidence.

## Check the study locally

With Mohr’s frontend dependencies installed, run `node --test docs/research/payday.test.cjs` from the repository root. Separately, use Tab, arrow keys, Space and Start over. Check that focus remains visible, the status is announced and no values are clipped at 320 pixels. Repeat with a touch device.
