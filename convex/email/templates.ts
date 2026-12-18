import { splitHeadline } from '../../src/lib/format'

// Inline the light palette so the email still works without style blocks.
// Only the pelican and parish map need images. All copy stays selectable.
const paper = '#f2edf8'
const ink = '#281539'
const muted = '#63556e'
const violet = '#6132a3'
const line = '#e1d6eb'
const font =
  "'DM Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, sans-serif"
const table = 'role="presentation" cellspacing="0" cellpadding="0" border="0"'

type EmailLink = { label: string; href: string }
type RecordLinks = { receiptUrl?: string; sourceUrl?: string }
type EmailRecord = RecordLinks & {
  headline: string
  stamp?: string
  summary?: string
}

export type EmailTemplate = {
  siteUrl: string
  edition: string
  title: string
  preview: string
  stamp?: string
  paragraphs?: string[]
  bullets?: string[]
  code?: string
  records?: EmailRecord[]
  recordsHeading?: string
  primaryRecord?: RecordLinks
  action?: EmailLink
  reply?: string
  footerLinks?: EmailLink[]
  footer?: string
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

export function safeUrl(value: string): string | null {
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) &&
      !url.username &&
      !url.password
      ? value
      : null
  } catch {
    return null
  }
}

function link(label: string, href: string): string {
  return `<a class="email-accent" href="${escapeHtml(href)}" style="color:${violet};text-decoration:underline;text-underline-offset:3px;">${escapeHtml(label)}</a>`
}

function headline(text: string): string {
  return splitHeadline(text)
    .map((part, i) =>
      i % 2
        ? `<span class="email-accent" style="color:${violet};">${escapeHtml(part)}</span>`
        : escapeHtml(part),
    )
    .join('')
}

function stamp(text: string): string {
  return `<p class="email-muted" style="margin:0 0 8px;font-size:15px;line-height:1.4;font-weight:600;color:${muted};">${escapeHtml(text)}</p>`
}

function paragraph(text: string): string {
  return `<p class="email-copy" style="margin:12px 0 0;font-size:17px;line-height:1.55;text-wrap:pretty;color:#503f5e;">${escapeHtml(text).replaceAll('\n', '<br>')}</p>`
}

function button(label: string, href: string): string {
  return `<a class="email-button" href="${escapeHtml(href)}" style="display:inline-block;background-color:${violet};color:#fffcff;border:12px solid ${violet};border-left-width:20px;border-right-width:20px;border-radius:12px;font-size:16px;line-height:22px;font-weight:bold;text-align:center;text-decoration:none;">${escapeHtml(label)}</a>`
}

function recordLinks(record: RecordLinks, primary = false): string {
  const receipt = record.receiptUrl && safeUrl(record.receiptUrl)
  const source = record.sourceUrl && safeUrl(record.sourceUrl)
  const links = [
    receipt ? (primary ? button : link)('Read the receipt', receipt) : '',
    source && source !== receipt ? link('Official record', source) : '',
    receipt ? link('Report an error', receipt + '#correction') : '',
  ].filter(Boolean)
  if (!links.length) return ''
  return `<div style="margin-top:${primary ? 10 : 0}px;font-size:15px;font-weight:bold;line-height:1.5;">${links.map((item) => `<span style="display:inline-block;margin:12px 16px 0 0;">${item}</span>`).join(' ')}</div>`
}

function recordRow(record: EmailRecord, margin: number): string {
  return `<div class="email-rule" style="margin-top:${margin}px;padding-top:20px;border-top:1px solid ${line};">
${record.stamp ? stamp(record.stamp) : ''}
<h2 class="email-ink" style="margin:0;color:${ink};font-size:22px;line-height:1.22;letter-spacing:-0.55px;text-wrap:balance;">${headline(record.headline)}</h2>
${record.summary ? paragraph(record.summary) : ''}
${recordLinks(record)}
</div>`
}

function masthead(site: string, edition: string): string {
  return `<table ${table} width="100%" style="width:100%;font-family:${font};"><tr>
<td width="60" valign="middle" style="padding-right:10px;"><img src="${site}/brand/pelican-email.png" width="56" height="56" alt="" style="display:block;border:0;"></td>
<td valign="middle"><a href="${site}" class="email-ink email-name" style="color:${ink};font-size:25px;line-height:1.2;font-weight:800;letter-spacing:-1px;text-decoration:none;">Public Parish</a>
<p class="email-accent" style="margin:3px 0 0;font-size:15px;line-height:1.3;font-weight:600;color:${violet};">${escapeHtml(edition)}</p></td>
<td align="right" width="80"><img class="email-map" src="${site}/brand/parishes-email.png" width="80" height="80" alt="" style="display:block;border:0;"></td>
</tr></table>`
}

export function renderEmail(options: EmailTemplate): string {
  const site = escapeHtml(
    safeUrl(options.siteUrl.replace(/\/$/, '')) ??
      'https://www.publicparish.com',
  )
  const footerLinks = options.footerLinks
    ?.filter(({ href }) => safeUrl(href))
    .map(({ label, href }) => link(label, href))
    .join(' &nbsp; · &nbsp; ')
  const bullets = options.bullets
    ?.map(
      (text) =>
        `<li style="margin:7px 0 0;padding-left:4px;text-wrap:pretty;">${escapeHtml(text)}</li>`,
    )
    .join('')
  // Keep inbox snippets from running into the masthead on short messages.
  const preview =
    escapeHtml(options.preview.slice(0, 180)) + '&zwnj;&nbsp;'.repeat(60)
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${escapeHtml(options.title)}</title>
<style>
:root{color-scheme:light dark;supported-color-schemes:light dark}
@media only screen and (max-width:480px){
.email-outer{padding:10px 10px 18px!important}
.email-brand{padding:0 8px 10px!important}
.email-name{font-size:22px!important}
.email-map{width:58px!important;height:58px!important}
.email-content{padding:22px 19px!important}
.email-title{font-size:27px!important}
}
@media (prefers-color-scheme:light){
table.email-page{background-image:linear-gradient(#e8dbf9,${paper} 420px)}
}
@media (prefers-color-scheme:dark){
.email-page{background:#201429!important;color:#f9f2fc!important}
.email-content{background-color:#30203f!important;border-color:#57416c!important}
.email-ink,.email-content{color:#f9f2fc!important}
.email-copy{color:#e5d9ef!important}
.email-muted{color:#c8b9d5!important}
.email-accent{color:#d3afff!important}
.email-code{background-color:#482b61!important;color:#e1c7ff!important}
.email-button{background-color:#d3afff!important;border-color:#d3afff!important;color:#2c143d!important}
.email-rule{border-color:#57416c!important}
}
</style>
</head><body class="email-page" style="margin:0;padding:0;background-color:${paper};color:${ink};-webkit-text-size-adjust:100%;">
<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${preview}</div>
<table ${table} class="email-page" width="100%" bgcolor="${paper}" style="width:100%;background-color:${paper};"><tr><td class="email-outer" align="center" style="padding:18px 16px 26px;">
<!--[if mso]><table ${table} width="600" align="center"><tr><td><![endif]-->
<table ${table} width="100%" align="center" style="width:100%;max-width:600px;margin:0 auto;table-layout:fixed;text-align:left;font-family:${font};">
<tr><td class="email-brand" style="padding:0 12px 14px;">${masthead(site, options.edition)}</td></tr>
<tr><td class="email-content" bgcolor="#fffcff" style="padding:32px;background-color:#fffcff;color:${ink};border:1px solid ${line};border-radius:18px;overflow-wrap:anywhere;word-break:break-word;text-align:left;">
${options.stamp ? stamp(options.stamp) : ''}
<h1 class="email-title email-ink" style="margin:0;font-size:32px;line-height:1.15;letter-spacing:-1px;text-wrap:balance;color:${ink};">${headline(options.title)}</h1>
${options.paragraphs?.map(paragraph).join('') ?? ''}
${bullets ? `<ul class="email-copy" style="padding:0 0 0 21px;margin:16px 0 0;color:#503f5e;font-size:16px;line-height:1.5;">${bullets}</ul>` : ''}
${options.code ? `<p class="email-code" style="margin:20px 0 0;padding:16px 0;background-color:#ede1fc;border-radius:12px;text-align:center;font-family:Consolas,monospace;font-size:34px;line-height:1.4;letter-spacing:6px;color:${violet};font-weight:bold;">${escapeHtml(options.code)}</p>` : ''}
${options.primaryRecord ? recordLinks(options.primaryRecord, true) : ''}
${options.recordsHeading ? `<p class="email-muted" style="margin:24px 0 0;font-size:15px;font-weight:bold;color:${muted};">${escapeHtml(options.recordsHeading)}</p>` : ''}
${options.records?.map((record, i) => recordRow(record, i === 0 && options.recordsHeading ? 10 : 22)).join('') ?? ''}
${options.action && safeUrl(options.action.href) ? `<div style="margin-top:22px;">${button(options.action.label, options.action.href)}</div>` : ''}
${options.reply ? `<p class="email-rule email-muted" style="border-top:1px dashed #c7b8d6;padding-top:18px;margin:24px 0 0;font-size:15px;line-height:1.5;text-wrap:pretty;color:${muted};">${escapeHtml(options.reply)}</p>` : ''}
</td></tr>
<tr><td class="email-muted" align="center" style="padding:18px 12px 0;text-align:center;font-size:14px;line-height:1.55;text-wrap:pretty;color:${muted};">
${escapeHtml(options.footer ?? 'Free and nonpartisan. Built for Louisiana.')}
${footerLinks ? `<p style="margin:10px 0 0;">${footerLinks}</p>` : ''}
</td></tr></table><!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`
}

export function verificationEmail(
  siteUrl: string,
  code: string,
  forQuestion = false,
) {
  const help = 'If you didn’t request a code, you can ignore this email.'
  const pause = forQuestion ? 'Question alerts are paused. ' : ''
  return {
    subject: 'Your Public Parish code',
    text: `Your Public Parish code is ${code}. It expires in 10 minutes. ${pause}${help}`,
    html: renderEmail({
      siteUrl,
      edition: 'Email alerts',
      title: 'Confirm your email',
      preview: 'Your code for Public Parish alerts expires in 10 minutes.',
      paragraphs: [
        forQuestion
          ? 'Enter this code on Public Parish within 10 minutes to save your choices. Question alerts are paused.'
          : 'Enter this code on Public Parish within 10 minutes to start getting alerts.',
      ],
      code,
      footer: help,
    }),
  }
}
