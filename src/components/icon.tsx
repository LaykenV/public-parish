const icons = {
  file: 'M5 2h9l5 5v15H5zm9 0v6h5m-10 5h6m-6 4h4',
  share: 'M8 9H4v12h16V9h-4m-4 5V2m-4 4 4-4 4 4',
  moon: 'M20 14A9 9 0 0 1 10 3a9 9 0 1 0 10 11Z',
  sun: 'M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  expand: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
  minus: 'M5 12h14',
  plus: 'M5 12h14m-7-7v14',
  menu: 'M3 8h18M3 16h18',
  saved: 'M6 3h12a1 1 0 0 1 1 1v17l-7-5-7 5V4a1 1 0 0 1 1-1Z',
  alerts: 'M18 9a6 6 0 0 0-12 0c0 6-3 6-3 8h18c0-2-3-2-3-8M10 21h4',
  ask: 'M20 11a8.5 8.5 0 1 1-17 0 8.5 8.5 0 1 1 17 0M17.5 17l4 4',
  go: 'M4 12h16m-7-7 7 7-7 7',
  arrow: 'M5 19 19 5M6 5h13v13',
  pin: 'M19 10q0 5-7 12-7-7-7-12a7 7 0 1 1 14 0M14.5 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
  map: 'M2 6l6-3 8 3 6-3v15l-6 3-8-3-6 3zM8 3v15m8-12v15',
  compare: 'M2 15h20M5 19h14M7 15a5 5 0 0 1 10 0M12 3v3M4 7l2 2m14-2-2 2',
  filter:
    'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0m6 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  close: 'M6 6l12 12M18 6 6 18',
  down: 'M6 9l6 6 6-6',
  check: 'M4 12l5 5L20 6',
  chat: 'M21 11a9 8 0 1 0-16 5L3 21l6-2a9 8 0 0 0 12-8Z',
}

export function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      stroke="currentColor"
      fill="none"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      <path d={icons[name]} />
    </svg>
  )
}
