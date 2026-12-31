const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')
const { test } = require('node:test')

// Use Mohr's existing frontend test dependencies, without bundling the study.
const fromFrontend = createRequire(resolve(__dirname, '../../frontend/package.json'))
const { JSDOM } = fromFrontend('jsdom')
const { within } = fromFrontend('@testing-library/dom')

function openStudy(t) {
  const html = readFileSync(resolve(__dirname, 'payday.html'), 'utf8')
  const { window } = new JSDOM(html, { runScripts: 'dangerously' })
  t.after(() => window.close())
  const { document } = window
  const page = within(document.body)
  const payday = within(page.getByRole('group', { name: 'Next payday' }))
  const update = within(page.getByRole('group', { name: 'Last balance update' }))

  return {
    document,
    window,
    early: payday.getByRole('radio', { name: 'Sep 4' }),
    delayed: payday.getByRole('radio', { name: 'Sep 8' }),
    fresh: update.getByRole('radio', { name: 'Aug 28' }),
    stale: update.getByRole('radio', { name: 'Aug 24' }),
    ticket: page.getByRole('checkbox', { name: /concert ticket/i }),
    reset: page.getByRole('button', { name: 'Start over' }),
    summary: page.getByRole('status'),
    projected: document.getElementById('projected'),
    payment: document.getElementById('payment'),
  }
}

for (const [delay, buy, projected, result] of [
  [false, false, '$235', '$135 above'],
  [false, true, '$145', '$45 above'],
  [true, false, '$115', '$15 above'],
  [true, true, '$25', '$75 below'],
]) {
  test((delay ? 'Sep 8' : 'Sep 4') + (buy ? ' with ticket' : ' without ticket'), t => {
    const view = openStudy(t)
    if (delay) view.delayed.click()
    if (buy) view.ticket.click()

    assert.equal(view.projected.textContent, projected)
    assert.equal(view.payment.textContent, delay ? '−$120' : 'After payday')
    const summary = view.summary.textContent.replace(/\s+/g, ' ')
    assert.ok(summary.includes(result + ' the $100 cushion'), summary)
    assert.ok(summary.includes(projected + ' in checking'), summary)
    assert.ok(summary.includes(delay ? 'Sep 8' : 'Sep 4'), summary)

    view.stale.click()
    assert.match(view.summary.textContent, /Estimate paused/)
    assert.match(view.summary.textContent, /Aug 24/)
    assert.equal(view.projected.textContent, 'Unknown')
    assert.ok(!view.summary.textContent.includes(projected))
    view.ticket.click()
    assert.equal(view.projected.textContent, 'Unknown')
    view.ticket.click()
    view.fresh.click()
    assert.equal(view.projected.textContent, projected)
  })
}

test('start over and restored tabs reset the study between participants', t => {
  const view = openStudy(t)
  for (const reset of [
    () => view.reset.click(),
    () => view.window.dispatchEvent(new view.window.Event('pageshow')),
  ]) {
    view.delayed.click()
    view.ticket.click()
    view.stale.click()
    reset()
    assert.ok(view.early.checked && view.fresh.checked && !view.ticket.checked)
    assert.equal(view.projected.textContent, '$235')
    assert.equal(view.payment.textContent, 'After payday')
  }
})

test('the study discloses its purpose and has only local, labelled controls', t => {
  const { document, summary } = openStudy(t)
  assert.match(document.body.textContent, /Study only/)
  assert.match(document.body.textContent, /Fictional data/)
  assert.equal(summary.getAttribute('aria-atomic'), 'true')
  const page = within(document.body)
  const main = page.getByRole('main')
  assert.equal(within(main).getByRole('heading', { level: 1 }).textContent, 'Before payday')
  assert.equal(document.querySelectorAll('input').length, 5)
  for (const input of document.querySelectorAll('input')) {
    assert.ok(input.labels.length && ['checkbox', 'radio'].includes(input.type))
  }
  const policy = document.querySelector('meta[http-equiv="Content-Security-Policy"]').content
  assert.match(policy, /default-src 'none'/)
  assert.match(policy, /form-action 'none'/)
  assert.equal(document.querySelectorAll('[src], a[href], link, iframe').length, 0)
  assert.doesNotMatch(document.scripts[0].textContent, /fetch|localStorage|sessionStorage|indexedDB|cookie|sendBeacon/)
})
