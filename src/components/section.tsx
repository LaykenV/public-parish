// A section that opens on a heavy ink rule and an uppercase label.
export function Section({
  title,
  aside,
  className = 'mt-10',
  children,
}: {
  title: string
  aside?: React.ReactNode
  className?: string
  children: React.ReactNode
}) {
  return (
    <section className={className}>
      <div className="section-head flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 className="label">{title}</h2>
        {aside}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  )
}

export function PageTitle({ children }: { children: React.ReactNode }) {
  return (
    <h1 className="text-[34px] leading-[1.08] font-black tracking-[-0.02em] lg:text-[44px]">
      {children}
    </h1>
  )
}
