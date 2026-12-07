// A small spinning ring for work in progress. It takes the text color, so
// it reads on a violet button and on a plain panel alike. Screen readers
// skip it; the caller says what is happening in words.
export function Spinner({ className = '' }: { className?: string }) {
  return <span aria-hidden="true" className={`spinner ${className}`} />
}
