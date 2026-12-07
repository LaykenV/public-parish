import { Spinner } from './spinner'

// The Ask submit button. While a question is out it keeps its size and
// color, shows a spinner in place of the label, and reads as "Asking".
export function AskButton({
  busy,
  disabled,
}: {
  busy: boolean
  disabled: boolean
}) {
  return (
    <button
      aria-busy={busy || undefined}
      className="btn btn-primary flex-none"
      disabled={busy || disabled}
      type="submit"
    >
      <span className="btn-busy-label">
        <span className={busy ? 'invisible' : undefined}>Ask</span>
        {busy ? (
          <>
            <Spinner />
            <span className="sr-only">Asking</span>
          </>
        ) : null}
      </span>
    </button>
  )
}

// The line under a question while Ask checks the records.
export function AskPending({
  question,
  label,
}: {
  question: string
  label: string
}) {
  return (
    <div data-testid="ask-pending">
      <p className="text-[17px] leading-snug font-[650]">{question}</p>
      <p className="mt-2 flex items-center gap-2.5 text-[15px] text-ink-soft">
        <Spinner className="text-violet" />
        {label}
      </p>
    </div>
  )
}
