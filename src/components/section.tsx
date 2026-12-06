// A titled block of a page. `lede` is one quiet line under the title.
export function Section({
  title,
  lede,
  aside,
  className = 'mt-12',
  children,
}: {
  title: string
  lede?: string
  aside?: React.ReactNode
  className?: string
  children: React.ReactNode
}) {
  return (
    <section className={className}>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div>
          <h2 className="title-section">{title}</h2>
          {lede ? (
            <p className="mt-1 text-[16px] text-ink-soft">{lede}</p>
          ) : null}
        </div>
        {aside}
      </div>
      <div className="mt-5">{children}</div>
    </section>
  )
}

export function PageTitle({ children }: { children: React.ReactNode }) {
  return <h1 className="title-page">{children}</h1>
}
