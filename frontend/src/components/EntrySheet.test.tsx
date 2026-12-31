import { StrictMode } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { EntrySheet } from './EntrySheet'

function Fixture({ revision = 0 }: { revision?: number }) {
  return (
    <StrictMode>
      <a href="#account-create-heading" data-entry-trigger="account-create-heading">
        <span>Add account</span>
      </a>
      <button type="button" data-entry-trigger="account-create-heading">Start here</button>
      <button type="button" data-entry-trigger="other">Other</button>
      <EntrySheet headingId="account-create-heading" label="Add account" completeKey={revision}>
        <section>
          <h3 id="account-create-heading" tabIndex={-1}>Add account</h3>
          <label>Name<input /></label>
        </section>
      </EntrySheet>
    </StrictMode>
  )
}

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
})

describe('EntrySheet', () => {
  it('focuses the heading and restores the matching trigger without losing a draft', async () => {
    const user = userEvent.setup()
    render(<Fixture />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    const trigger = screen.getByRole('link', { name: 'Add account' })
    await user.click(trigger.querySelector('span')!)
    expect(screen.getByRole('dialog', { name: 'Add account' })).toBeVisible()
    expect(screen.getByRole('heading')).toHaveFocus()
    expect(document.body.style.overflow).toBe('hidden')
    await user.type(screen.getByRole('textbox'), 'Checking')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(document.body.style.overflow).toBe('')
    expect(trigger).toHaveFocus()
    const second = screen.getByRole('button', { name: 'Start here' })
    await user.click(second)
    expect(screen.getByRole('textbox')).toHaveValue('Checking')
    await user.click(screen.getByRole('button', { name: /close/i }))
    expect(second).toHaveFocus()
  })

  it('opens a linked form and cleans up its fragment without losing filters', async () => {
    window.history.replaceState({ idx: 1 }, '', '/accounts?tab=all#account-create-heading')
    const user = userEvent.setup()
    render(<Fixture />)
    expect(screen.getByRole('heading')).toHaveFocus()
    await user.click(screen.getByRole('dialog'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(window.location.hash).toBe('')
    expect(window.location.search).toBe('?tab=all')
    expect(window.history.state).toEqual({ idx: 1 })
    expect(screen.getByRole('link')).toHaveFocus()
  })

  it('follows fragment changes and clears only the matching link on cancel', () => {
    render(<Fixture />)
    window.history.pushState(null, '', '/accounts#account-create-heading')
    fireEvent(window, new HashChangeEvent('hashchange'))
    expect(screen.getByRole('heading')).toHaveFocus()
    window.history.replaceState(null, '', '/accounts#summary')
    fireEvent(window, new PopStateEvent('popstate'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(window.location.hash).toBe('#summary')
    fireEvent.click(screen.getByRole('link'))
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(window.location.hash).toBe('#summary')
  })

  it('does not dismiss on a drag from the form, and resets the scroll position on reopen', async () => {
    const user = userEvent.setup()
    render(<Fixture />)
    await user.click(screen.getByRole('link'))
    const dialog = screen.getByRole('dialog')
    const content = dialog.lastElementChild!
    content.scrollTop = 320
    fireEvent.pointerDown(screen.getByRole('textbox'))
    fireEvent.click(dialog, { detail: 1 })
    expect(dialog).toBeVisible()
    await user.click(dialog)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(screen.getByRole('link'))
    expect(content.scrollTop).toBe(0)
  })

  it('closes only on successful submission, and restores scrolling on unmount', async () => {
    const user = userEvent.setup()
    const view = render(<Fixture />)
    await user.click(screen.getByRole('link'))
    await user.click(screen.getByRole('textbox'))
    view.rerender(<Fixture />)
    expect(screen.getByRole('textbox')).toHaveFocus()
    view.rerender(<Fixture revision={1} />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('link')).toHaveFocus()
    await user.click(screen.getByRole('link'))
    expect(screen.getByRole('dialog')).toBeVisible()
    view.unmount()
    expect(document.body.style.overflow).toBe('')
  })

  it('leaves unrelated, modified and non-primary clicks alone', () => {
    render(<Fixture />)
    fireEvent.click(screen.getByRole('button', { name: 'Other' }))
    const trigger = screen.getByRole('button', { name: 'Start here' })
    fireEvent.click(trigger, { metaKey: true })
    fireEvent.click(trigger, { ctrlKey: true })
    fireEvent.click(trigger, { shiftKey: true })
    fireEvent.click(trigger, { altKey: true })
    fireEvent.click(trigger, { button: 1 })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
