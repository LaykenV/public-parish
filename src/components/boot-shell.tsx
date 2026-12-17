// Set paper color before the stylesheet paints, including on deep links.
export const BOOT_ROUTE_SCRIPT = `
(() => {
  let dark = matchMedia('(prefers-color-scheme: dark)').matches
  try {
    const setting = localStorage.getItem('pp-theme')
    if (setting) dark = setting === 'dark'
  } catch {}
  document.documentElement.classList.toggle('dark', dark)
  if (dark) document.querySelector('meta[name="theme-color"]').content = '#331e44'
})()`

export function BootShell() {
  return (
    <div className="site-head" aria-busy="true">
      <div className="site-bar">
        <span className="paper-brand">
          <img alt="" src="/brand/pelican-320.webp" />
          Public Parish
        </span>
      </div>
    </div>
  )
}
