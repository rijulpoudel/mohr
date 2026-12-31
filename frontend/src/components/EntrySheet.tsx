import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import styles from './EntrySheet.module.css'

type EntrySheetProps = {
  headingId: string
  label: string
  children: ReactNode
  completeKey?: number | string
  busy?: boolean
}

const nativeModal =
  typeof HTMLDialogElement !== 'undefined' && typeof HTMLDialogElement.prototype.showModal === 'function'

export function EntrySheet({ headingId, label, children, completeKey, busy = false }: EntrySheetProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const backdropPress = useRef(false)
  const fragment = '#' + headingId
  const [open, setOpen] = useState(() => window.location.hash === fragment)
  const [lastComplete, setLastComplete] = useState(completeKey)

  if (!Object.is(lastComplete, completeKey)) {
    setLastComplete(completeKey)
    setOpen(false)
  }

  function dismiss() {
    if (!busy) setOpen(false)
  }

  useLayoutEffect(() => {
    function onTrigger(event: MouseEvent) {
      if (
        event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey ||
        event.altKey || event.shiftKey || !(event.target instanceof Element)
      ) return
      const trigger = event.target.closest<HTMLElement>('[data-entry-trigger]')
      if (
        trigger?.dataset.entryTrigger !== headingId ||
        trigger.matches('[download], [target]:not([target="_self"]), [aria-disabled="true"]')
      ) return
      event.preventDefault()
      opener.current = trigger
      setOpen(true)
    }
    function syncFragment() {
      setOpen(window.location.hash === fragment)
    }

    document.addEventListener('click', onTrigger)
    window.addEventListener('hashchange', syncFragment)
    window.addEventListener('popstate', syncFragment)
    return () => {
      document.removeEventListener('click', onTrigger)
      window.removeEventListener('hashchange', syncFragment)
      window.removeEventListener('popstate', syncFragment)
    }
  }, [fragment, headingId])

  useLayoutEffect(() => {
    const panel = dialog.current
    if (!panel) return
    function pageTrigger() {
      return Array.from(document.querySelectorAll<HTMLElement>('[data-entry-trigger]'))
        .find((item) => item.dataset.entryTrigger === headingId)
    }
    if (!open) {
      if (window.location.hash === fragment) {
        const { pathname, search } = window.location
        window.history.replaceState(window.history.state, '', pathname + search)
      }
      // React restores the last focused field after layout cleanup. Return focus after that.
      if (opener.current) {
        const trigger = opener.current.isConnected ? opener.current : pageTrigger()
        trigger?.focus({ preventScroll: true })
        opener.current = null
      }
      return
    }

    opener.current ??= pageTrigger() ?? null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    if (nativeModal) panel.showModal()
    if (body.current) body.current.scrollTop = 0
    const heading = document.getElementById(headingId)
    if (heading) {
      heading.tabIndex = -1
      heading.focus({ preventScroll: true })
    }

    return () => {
      if (nativeModal) panel.close()
      document.body.style.overflow = previousOverflow
    }
  }, [open, fragment, headingId])

  return (
    <dialog
      ref={dialog}
      className={styles.sheet}
      aria-label={label}
      open={nativeModal ? undefined : open}
      onCancel={(event) => {
        event.preventDefault()
        dismiss()
      }}
      onKeyDown={(event) => {
        if (nativeModal || event.defaultPrevented || event.nativeEvent.isComposing) return
        if (event.key === 'Escape') dismiss()
      }}
      onPointerDown={(event) => {
        const onBackdrop = event.target === event.currentTarget
        backdropPress.current = onBackdrop && !busy
        if (onBackdrop && busy) event.preventDefault()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && (!event.detail || backdropPress.current)) {
          dismiss()
        }
      }}
    >
      <button
        type="button"
        className={styles.close}
        aria-label={'Close ' + label}
        disabled={busy}
        onClick={dismiss}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          width="20"
          height="20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        >
          <path d="m6 6 12 12M18 6 6 18" />
        </svg>
      </button>
      <div ref={body} className={styles.body}>
        {children}
      </div>
    </dialog>
  )
}
