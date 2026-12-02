// Build the Sparkling Standard commercial sales packet.
//
// Source assets are read from this repository. Output is written outside the
// product repository, by default into the owner's master workspace, so no
// customer-facing or internal packet is ever served by the website.
//
//   node scripts/commercial/build-commercial-packet.mjs
//   COMMERCIAL_PACKET_OUT="C:\path\to\output" node scripts/commercial/build-commercial-packet.mjs
//
// The build renders US Letter PDFs with Chromium, screenshots every page for
// visual proof, and fails if any page content overflows its sheet.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const ROOT = process.cwd();
const DEFAULT_OUT =
  'C:\\Users\\thoma\\Documents\\Sparkling-Standard-Master\\05-Business-Operations\\Business HQ\\05_COMMERCIAL_PROSPECTING\\Commercial_Sales_Packet_2026-12-01';
const OUT_DIR = path.resolve(process.env.COMMERCIAL_PACKET_OUT || DEFAULT_OUT);
const P0_DIR = path.join(OUT_DIR, '01_P0_Leave_Behind_Print');
const DOCS_DIR = path.join(OUT_DIR, '02_Customer_Facing_Documents');
const INTERNAL_DIR = path.join(OUT_DIR, '03_Internal_Forms_and_Guides');
const SOURCES_DIR = path.join(OUT_DIR, '04_Editable_Sources');
const PROOFS_DIR = path.join(OUT_DIR, '05_Proofs');
const PRIVATE_DIR = path.join(OUT_DIR, '06_Private_Vendor_Documents');
const RENDER_DIR = path.join(os.tmpdir(), 'opencode', 'commercial-render');

const SITE = 'https://sparkling-standard.com';
const VERSION = '1.0';
const DATE_LABEL = 'December 2026';
const DOC_DATE = '2026-12-01';

const FACTS = {
  brand: 'Sparkling Standard Cleaning Co.',
  legal: 'Sparkling Standard LLC',
  slogan: 'Standards That Sparkle.',
  founder: 'Hayli',
  founderRole: 'Founder & Owner-Operator',
  phone: '(850) 426-8479',
  phoneHref: 'tel:+18504268479',
  email: 'customer-service@sparkling-standard.com',
  site: 'sparkling-standard.com',
  siteUrl: SITE,
  hours: 'Seven days a week, 7:00 a.m. \u2013 7:00 p.m.',
  serviceArea:
    'Pensacola, Cantonment and surrounding communities within about an hour of Cantonment, with select nearby service into Alabama.',
  qrDestination:
    'https://sparkling-standard.com/commercial-cleaning/?utm_source=commercial&utm_medium=outreach&utm_campaign=commercial_walkthrough&utm_content=packet',
  gl: '$1,000,000 each occurrence / $2,000,000 general aggregate',
  wc: 'Workers\u2019 compensation coverage active',
};

const fileUrl = (relative) => pathToFileURL(path.join(ROOT, relative)).href;
const LOGO_URL = fileUrl('public/brand/sparkling-standard-circular-logo-1024.png');
const QR_URL = fileUrl('public/marketing/qr/commercial-packet-print.png');
const FONT = {
  fraunces: fileUrl('public/fonts/fraunces-normal-latin.woff2'),
  frauncesItalic: fileUrl('public/fonts/fraunces-italic-latin.woff2'),
  nunito: fileUrl('public/fonts/nunito-sans-normal-latin.woff2'),
  nunitoItalic: fileUrl('public/fonts/nunito-sans-italic-latin.woff2'),
  greatVibes: fileUrl('public/fonts/great-vibes-normal-latin.woff2'),
};

const css = () => `
@font-face { font-family:'Fraunces'; src:url('${FONT.fraunces}') format('woff2'); font-weight:300 700; font-style:normal; }
@font-face { font-family:'Fraunces'; src:url('${FONT.frauncesItalic}') format('woff2'); font-weight:300 700; font-style:italic; }
@font-face { font-family:'Nunito Sans'; src:url('${FONT.nunito}') format('woff2'); font-weight:200 1000; font-style:normal; }
@font-face { font-family:'Nunito Sans'; src:url('${FONT.nunitoItalic}') format('woff2'); font-weight:200 1000; font-style:italic; }
@font-face { font-family:'Great Vibes'; src:url('${FONT.greatVibes}') format('woff2'); font-weight:400; font-style:normal; }

:root {
  --cream-50:#fdfbf8; --cream-100:#f9f3ed; --cream-200:#f1e7dd;
  --sand-300:#e4d5c7; --sand-400:#cdb9a8;
  --taupe-500:#8c7a70; --taupe-600:#6f5f57;
  --ink-700:#4a3b40; --ink-800:#3d3036; --ink-900:#302429;
  --rose-50:#fdf4f5; --rose-100:#f9e6e9; --rose-300:#e8b3bf; --rose-500:#c97285;
  --rose-600:#b15a6f; --rose-700:#93475b; --rose-800:#7a3a4b;
  --champagne-100:#f7efdf; --champagne-300:#e3cda4; --champagne-500:#c6a369; --champagne-700:#8a6d38;
  --font-display:'Fraunces', Georgia, serif;
  --font-body:'Nunito Sans', system-ui, -apple-system, 'Segoe UI', Arial, sans-serif;
}
* { box-sizing:border-box; }
html, body { margin:0; padding:0; background:#fff; }
body { font-family:var(--font-body); font-size:8.5pt; line-height:1.38; color:var(--ink-800); -webkit-print-color-adjust:exact; print-color-adjust:exact; }
@page { size:8.5in 11in; margin:0; }
.sheet { width:8.5in; height:11in; position:relative; overflow:hidden; page-break-after:always; background:var(--cream-50); }
.sheet:last-child { page-break-after:auto; }
.sheet::before { content:''; position:absolute; left:0; top:0; right:0; height:0.052in; background:linear-gradient(90deg,var(--rose-700) 0%,var(--rose-500) 34%,var(--champagne-500) 68%,var(--champagne-300) 100%); }
.sheet-inner { position:absolute; inset:0; padding:0.42in 0.62in 0.78in; display:flex; flex-direction:column; }
.content { flex:1 1 auto; min-height:0; overflow:hidden; }

.doc-header { display:flex; align-items:flex-start; justify-content:space-between; gap:0.22in; padding-bottom:0.09in; border-bottom:0.006in solid var(--sand-300); margin-bottom:0.14in; flex:0 0 auto; }
.brand-lockup { display:flex; align-items:center; gap:0.11in; min-width:0; }
.brand-logo { width:0.58in; height:0.58in; object-fit:contain; flex:0 0 auto; }
.brand-name { font-family:var(--font-display); font-weight:600; font-size:12.2pt; line-height:1.05; color:var(--ink-900); letter-spacing:0.01em; }
.brand-sub { margin-top:0.025in; font-size:6.1pt; font-weight:800; letter-spacing:0.17em; text-transform:uppercase; color:var(--rose-700); }
.doc-meta { text-align:right; font-size:6.2pt; line-height:1.35; color:var(--taupe-600); flex:0 0 auto; }
.doc-meta strong { display:block; font-size:6.4pt; font-weight:900; letter-spacing:0.12em; text-transform:uppercase; color:var(--rose-700); }

.doc-footer { position:absolute; left:0.62in; right:0.62in; bottom:0.27in; display:flex; justify-content:space-between; align-items:flex-end; gap:0.2in; border-top:0.005in solid var(--sand-300); padding-top:0.06in; font-size:6.2pt; line-height:1.35; color:var(--taupe-600); }
.doc-footer strong { color:var(--ink-700); font-weight:800; }
.doc-footer .pg { font-weight:800; color:var(--rose-700); white-space:nowrap; }

.eyebrow { font-size:6.6pt; font-weight:900; letter-spacing:0.17em; text-transform:uppercase; color:var(--rose-700); margin:0 0 0.055in; }
h1 { font-family:var(--font-display); font-weight:600; font-size:27pt; line-height:1.01; color:var(--ink-900); letter-spacing:-0.01em; margin:0; }
h1.sm { font-size:22pt; }
h1.xs { font-size:19pt; }
.lead { font-size:9.5pt; line-height:1.43; color:var(--taupe-600); margin:0.09in 0 0; }
.rule { width:0.7in; height:0.022in; background:var(--champagne-500); margin:0.1in 0 0.11in; }
h2 { font-family:var(--font-display); font-weight:600; font-size:13pt; line-height:1.1; color:var(--ink-900); margin:0 0 0.065in; }
h2.sm { font-size:11pt; }
h3 { font-family:var(--font-display); font-weight:600; font-size:9.6pt; line-height:1.15; color:var(--ink-900); margin:0 0 0.04in; }
h4 { font-size:7.2pt; font-weight:900; letter-spacing:0.12em; text-transform:uppercase; color:var(--rose-700); margin:0 0 0.04in; }
p { margin:0 0 0.065in; }
p:last-child { margin-bottom:0; }
ul, ol { margin:0.02in 0 0.06in 0.16in; padding:0; }
li { margin-bottom:0.032in; }
.small { font-size:7.3pt; line-height:1.38; }
.tiny { font-size:6.2pt; line-height:1.34; }
.muted { color:var(--taupe-600); }
.rose { color:var(--rose-700); }
.gold { color:var(--champagne-700); }
.strong { font-weight:800; color:var(--ink-900); }
.center { text-align:center; }
.nowrap { white-space:nowrap; }
.mt-04 { margin-top:0.04in; }
.mt-06 { margin-top:0.06in; }
.mt-08 { margin-top:0.08in; }
.mt-10 { margin-top:0.1in; }
.mt-12 { margin-top:0.12in; }
.mt-16 { margin-top:0.16in; }
.mb-0 { margin-bottom:0; }

.grid-2 { display:grid; grid-template-columns:1fr 1fr; gap:0.13in; }
.grid-3 { display:grid; grid-template-columns:1fr 1fr 1fr; gap:0.11in; }
.grid-2--wide { grid-template-columns:1.28fr 0.72fr; }
.grid-2--narrow { grid-template-columns:0.72fr 1.28fr; }
.card { background:#fff; border:0.006in solid var(--sand-300); border-radius:0.06in; padding:0.11in 0.12in; }
.card--cream { background:var(--cream-100); }
.card--rose { background:var(--rose-100); border-color:var(--rose-300); }
.card--gold { background:var(--champagne-100); border-color:var(--champagne-300); }
.card p:last-child, .card ul:last-child { margin-bottom:0; }

.table { width:100%; border-collapse:collapse; font-size:7.3pt; line-height:1.3; }
.table th { background:var(--rose-100); color:var(--rose-800); text-align:left; font-size:6.2pt; font-weight:900; letter-spacing:0.08em; text-transform:uppercase; padding:0.05in 0.055in; border-bottom:0.006in solid var(--rose-300); vertical-align:bottom; }
.table td { padding:0.045in 0.055in; border-bottom:0.004in solid var(--sand-300); vertical-align:top; }
.table tr:nth-child(even) td { background:rgba(249,243,237,0.62); }
.table td:first-child { font-weight:800; color:var(--ink-900); }
.table--compact { font-size:6.9pt; }
.table--compact th, .table--compact td { padding:0.035in 0.045in; }
.table--plain td:first-child { font-weight:700; }
.table--plain tr:nth-child(even) td { background:transparent; }
.table--form td { height:0.36in; vertical-align:top; }
.table--form th, .table--form td { padding:0.055in 0.055in; }

.pill { display:inline-block; padding:0.014in 0.05in; border-radius:99px; font-size:5.9pt; font-weight:900; letter-spacing:0.045em; text-transform:uppercase; white-space:nowrap; }
.pill--rose { background:var(--rose-100); color:var(--rose-800); }
.pill--gold { background:var(--champagne-100); color:var(--champagne-700); }
.pill--ink { background:var(--ink-900); color:#fff; }
.pill--cream { background:var(--cream-200); color:var(--ink-700); }

.callout { border-left:0.034in solid var(--champagne-500); background:var(--champagne-100); padding:0.09in 0.11in; border-radius:0 0.04in 0.04in 0; }
.callout--rose { border-left-color:var(--rose-600); background:var(--rose-100); }
.callout p:last-child { margin-bottom:0; }
.callout .label { font-size:6.2pt; font-weight:900; letter-spacing:0.13em; text-transform:uppercase; color:var(--champagne-700); margin-bottom:0.03in; }
.callout--rose .label { color:var(--rose-800); }

.stat-grid { display:grid; grid-template-columns:repeat(3,1fr); gap:0.1in; }
.stat-grid--4 { grid-template-columns:repeat(4,1fr); }
.stat { border-top:0.018in solid var(--champagne-500); padding-top:0.055in; }
.stat strong { display:block; font-family:var(--font-display); font-size:11.5pt; line-height:1.08; color:var(--rose-700); }
.stat span { display:block; margin-top:0.025in; font-size:6.3pt; line-height:1.32; color:var(--taupe-600); }

.checks { list-style:none; margin:0; padding:0; }
.checks li { position:relative; padding-left:0.13in; margin-bottom:0.035in; }
.checks li::before { content:''; position:absolute; left:0.015in; top:0.045in; width:0.042in; height:0.042in; background:var(--champagne-500); transform:rotate(45deg); }
.checks--tight li { margin-bottom:0.022in; }

.steps { counter-reset:step; list-style:none; margin:0; padding:0; }
.steps li { counter-increment:step; position:relative; padding-left:0.22in; margin-bottom:0.062in; }
.steps li::before { content:counter(step); position:absolute; left:0; top:-0.012in; width:0.16in; height:0.16in; border-radius:50%; background:var(--rose-700); color:#fff; font-size:6.3pt; font-weight:900; display:flex; align-items:center; justify-content:center; }
.steps--2 { display:grid; grid-template-columns:1fr 1fr; gap:0 0.2in; }
.steps--2 li { break-inside:avoid; }

.step-grid { display:grid; grid-template-columns:1fr 1fr; gap:0.075in 0.17in; }
.step { display:flex; align-items:flex-start; gap:0.07in; }
.step-num { width:0.17in; height:0.17in; border-radius:50%; background:var(--rose-700); color:#fff; font-size:6.4pt; font-weight:900; display:flex; align-items:center; justify-content:center; flex:0 0 auto; margin-top:0.005in; }
.step-body strong { display:block; font-size:7.3pt; color:var(--ink-900); }
.step-body span { display:block; font-size:6.5pt; line-height:1.32; color:var(--taupe-600); }

.qr-block { display:flex; align-items:center; gap:0.11in; }
.qr-frame { width:0.92in; height:0.92in; padding:0.055in; background:#fff; border:0.006in solid var(--sand-300); border-radius:0.04in; flex:0 0 auto; }
.qr-frame img { width:100%; height:100%; display:block; }
.qr-copy { min-width:0; }
.qr-copy strong { display:block; font-size:7.2pt; color:var(--ink-900); }
.qr-copy span { display:block; font-size:6.4pt; line-height:1.35; color:var(--taupe-600); margin-top:0.02in; }

.contact-band { display:flex; justify-content:space-between; align-items:center; gap:0.18in; border-top:0.02in solid var(--champagne-500); padding-top:0.09in; }
.contact-band .phone { font-family:var(--font-display); font-size:13pt; font-weight:600; color:var(--rose-700); line-height:1; }
.contact-band .line { font-size:6.8pt; line-height:1.4; color:var(--taupe-600); }
.contact-band .line strong { color:var(--ink-800); }
.contact-band--compact { gap:0.12in; padding-top:0.07in; }
.contact-band--compact .phone { font-size:12pt; }
.contact-band--compact .qr-frame { width:0.76in; height:0.76in; padding:0.045in; }
.contact-band--compact .qr-copy span { font-size:6pt; }

.timeline { position:relative; padding-left:0.22in; }
.timeline::before { content:''; position:absolute; left:0.07in; top:0.06in; bottom:0.06in; width:0.008in; background:var(--rose-300); }
.timeline .step { position:relative; margin-bottom:0.09in; }
.timeline .step-num { position:absolute; left:-0.22in; margin-top:0; }

.form-section { margin-bottom:0.12in; }
.form-section h3 { font-size:7.9pt; letter-spacing:0.09em; text-transform:uppercase; color:var(--rose-700); border-bottom:0.006in solid var(--sand-300); padding-bottom:0.03in; margin-bottom:0.06in; }
.form-grid { display:grid; grid-template-columns:1fr 1fr; gap:0.06in 0.13in; }
.form-grid--3 { grid-template-columns:1fr 1fr 1fr; }
.form-grid--4 { grid-template-columns:1fr 1fr 1fr 1fr; }
.field { display:flex; flex-direction:column; gap:0.018in; min-width:0; }
.field label { font-size:5.9pt; font-weight:900; letter-spacing:0.055em; text-transform:uppercase; color:var(--taupe-600); }
.field .line { height:0.2in; border-bottom:0.006in solid var(--sand-400); background:rgba(249,243,237,0.5); }
.field .line--tall { height:0.38in; }
.field .line--box { border:0.006in solid var(--sand-400); border-radius:0.025in; background:rgba(249,243,237,0.35); height:0.34in; }
.field .line--box-sm { border:0.006in solid var(--sand-400); border-radius:0.025in; background:rgba(249,243,237,0.35); height:0.24in; }
.check-row { display:flex; flex-wrap:wrap; gap:0.035in 0.11in; }
.check { display:flex; align-items:center; gap:0.035in; font-size:6.7pt; color:var(--ink-700); }
.check .box { width:0.08in; height:0.08in; border:0.007in solid var(--ink-700); background:#fff; flex:0 0 auto; }
.form-note { font-size:6.1pt; line-height:1.32; color:var(--taupe-600); }

.cover { height:100%; display:flex; flex-direction:column; justify-content:space-between; }
.cover-top { display:flex; justify-content:space-between; align-items:flex-start; gap:0.3in; }
.cover-logo { width:1.25in; height:1.25in; }
.cover-kicker { font-size:7pt; font-weight:900; letter-spacing:0.2em; text-transform:uppercase; color:var(--rose-700); }
.cover-title { font-family:var(--font-display); font-weight:600; font-size:31pt; line-height:1.02; color:var(--ink-900); margin-top:0.08in; }
.cover-sub { font-family:var(--font-display); font-style:italic; font-size:13pt; color:var(--rose-700); margin-top:0.07in; }
.cover-rule { width:1.1in; height:0.028in; background:var(--champagne-500); margin:0.14in 0 0.13in; }
.cover-body { max-width:5.8in; font-size:9.2pt; line-height:1.46; color:var(--taupe-600); }
.cover-meta { display:flex; justify-content:space-between; gap:0.25in; border-top:0.018in solid var(--champagne-500); padding-top:0.1in; }
.cover-meta div { font-size:6.6pt; line-height:1.4; color:var(--taupe-600); }
.cover-meta strong { display:block; font-size:6.2pt; font-weight:900; letter-spacing:0.12em; text-transform:uppercase; color:var(--rose-700); margin-bottom:0.025in; }
.cover-list { list-style:none; margin:0; padding:0; }
.cover-list li { display:flex; gap:0.08in; align-items:baseline; font-size:8pt; padding:0.045in 0; border-bottom:0.004in solid var(--sand-300); }
.cover-list li span:first-child { color:var(--champagne-700); font-weight:900; width:0.18in; }
.cover-list li strong { color:var(--ink-900); }
.cover-list li span:last-child { color:var(--taupe-600); }

.contents-row { display:flex; align-items:baseline; gap:0.06in; padding:0.055in 0; border-bottom:0.004in solid var(--sand-300); font-size:8.1pt; }
.contents-row .num { width:0.22in; color:var(--champagne-700); font-weight:900; }
.contents-row .title { font-weight:800; color:var(--ink-900); }
.contents-row .desc { color:var(--taupe-600); font-size:6.8pt; }
.contents-row .dots { flex:1; border-bottom:0.004in dotted var(--sand-400); margin:0 0.06in; min-width:0.2in; }
.contents-row .pg { font-weight:900; color:var(--rose-700); }

.doc-code { font-size:5.8pt; letter-spacing:0.11em; text-transform:uppercase; color:var(--taupe-500); }
.section-break { margin-top:0.12in; }
.kpi-row { display:flex; gap:0.1in; }
.kpi { flex:1; background:#fff; border:0.006in solid var(--sand-300); border-radius:0.05in; padding:0.08in 0.09in; }
.kpi strong { display:block; font-family:var(--font-display); font-size:10pt; color:var(--rose-700); line-height:1.05; }
.kpi span { display:block; margin-top:0.025in; font-size:6.1pt; color:var(--taupe-600); }
.icon-check { display:inline-flex; align-items:center; justify-content:center; width:0.14in; height:0.14in; border-radius:50%; background:var(--rose-700); color:#fff; font-size:6pt; font-weight:900; margin-right:0.04in; }
.two-column-list { column-count:2; column-gap:0.22in; }
.two-column-list li { break-inside:avoid; }
`;

const header = (label, meta) => `
<header class="doc-header">
  <div class="brand-lockup">
    <img class="brand-logo" src="${LOGO_URL}" alt="Sparkling Standard logo">
    <div>
      <div class="brand-name">Sparkling Standard Cleaning Co.</div>
      <div class="brand-sub">${label}</div>
    </div>
  </div>
  <div class="doc-meta">
    <strong>${meta}</strong>
    Commercial vendor package<br>
    Version ${VERSION} &middot; ${DOC_DATE}<br>
    <span class="doc-code">${FACTS.legal}</span>
  </div>
</header>`;

const footer = (pageNo, total) => `
<footer class="doc-footer">
  <div>
    <strong>${FACTS.brand}</strong> &middot; ${FACTS.phone} &middot; ${FACTS.email}<br>
    ${FACTS.site} &middot; Locally owned &middot; Proudly American &middot; ${FACTS.hours}
  </div>
  <div class="pg">Page ${pageNo} of ${total}</div>
</footer>`;

const wrapPages = (pages, documentTitle) => {
  const total = pages.length;
  return pages
    .map((page, index) => {
      const pageNumber = index + 1;
      return `<section class="sheet" data-doc="${escapeAttr(documentTitle)}" data-page="${pageNumber}">
  <div class="sheet-inner">
    ${page.cover ? '' : header(page.label, page.meta)}
    <div class="content">${page.html}</div>
    ${page.cover ? '' : footer(pageNumber, total)}
  </div>
</section>`;
    })
    .join('\n');
};

const escapeAttr = (value) => String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;');

const htmlDocument = (title, pages) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<meta name="author" content="Sparkling Standard Cleaning Co.">
<meta name="description" content="Commercial cleaning vendor qualification and sales material for ${FACTS.brand}.">
<style>${css()}</style></head>
<body>${wrapPages(pages, title)}</body></html>`;

// ---------------------------------------------------------------- content helpers

const page = (label, meta, html, extra = {}) => ({ label, meta, html, ...extra });

const checkList = (items, className = 'checks') =>
  `<ul class="${className}">${items.map((item) => `<li>${item}</li>`).join('')}</ul>`;

const numberedList = (items) =>
  `<ol class="steps">${items.map((item) => `<li>${item}</li>`).join('')}</ol>`;

const table = (headers, rows, className = '') => `
<table class="table ${className}">
  <thead><tr>${headers.map((header) => `<th>${header}</th>`).join('')}</tr></thead>
  <tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody>
</table>`;

const qrBlock = (caption = 'Scan to request a commercial walkthrough') => `
<div class="qr-block">
  <div class="qr-frame"><img src="${QR_URL}" alt="QR code for the Sparkling Standard commercial walkthrough page"></div>
  <div class="qr-copy">
    <strong>${caption}</strong>
    <span>${FACTS.site}/commercial-cleaning<br>Camera opens the tracked commercial outreach page.</span>
  </div>
</div>`;

const contactBand = (compact = false) => `
<div class="contact-band ${compact ? 'contact-band--compact' : ''}">
  <div>
    <div class="phone">${FACTS.phone}</div>
    <div class="line"><strong>${FACTS.email}</strong> &middot; ${FACTS.site}</div>
    <div class="line">${FACTS.hours}</div>
  </div>
  ${qrBlock()}
</div>`;

const sectionLabel = (text) => `<div class="eyebrow">${text}</div>`;

// ---------------------------------------------------------------- Document A: capability statement

const capabilityPage = () =>
  page(
    'Capability Statement',
    'Commercial outreach',
    `
${sectionLabel('Commercial cleaning')}
<h1 style="font-size:25pt;">Commercial Cleaning. Exceptional Standards.</h1>
<p class="lead">A written scope, a named owner, and a standard you can inspect. Sparkling Standard provides recurring and one-time commercial cleaning for facilities that need dependable execution &mdash; not a generic route.</p>
<div class="rule" style="margin:0.08in 0 0.09in;"></div>
<div class="grid-2 grid-2--wide">
  <div>
    <p><strong>Sparkling Standard Cleaning Co.</strong> is a locally owned, owner-operated commercial cleaning company serving ${FACTS.serviceArea} Every commercial account begins with a walkthrough and a written scope built around the facility&rsquo;s actual surfaces, traffic, operating hours and access rules.</p>
    <p>We are deliberately clear about what is included, what is optional and what we do not do. That clarity protects your facility, your budget and the people who use the space.</p>
  </div>
  <div class="card card--gold">
    <h3>At a glance</h3>
    <ul class="checks checks--tight">
      <li>Owner-reviewed commercial scopes</li>
      <li>Written, facility-specific agreements</li>
      <li>Documented quality inspections</li>
      <li>Monthly invoicing, Net 15</li>
    </ul>
  </div>
</div>

<div class="grid-3 mt-10">
  <div class="card">
    <h3>Core capabilities</h3>
    <ul class="checks checks--tight">
      <li>Recurring janitorial service</li>
      <li>Restrooms, breakrooms and kitchenettes</li>
      <li>Hard floors, carpeted areas and edges</li>
      <li>Interior accessible glass and mirrors</li>
      <li>High-touch and customer-facing areas</li>
      <li>Trash, recycling and consumables where scoped</li>
    </ul>
  </div>
  <div class="card">
    <h3>Facilities we serve</h3>
    <ul class="checks checks--tight">
      <li>Professional offices and suites</li>
      <li>Churches and fellowship facilities</li>
      <li>Retail and showroom spaces</li>
      <li>Salons, studios and personal-care spaces</li>
      <li>Gyms and fitness facilities</li>
      <li>Medical and dental office common areas</li>
      <li>Property common areas and small warehouses</li>
    </ul>
  </div>
  <div class="card">
    <h3>How we work</h3>
    <ul class="steps" style="margin-left:0;">
      <li><strong>Walkthrough.</strong> We see the space and record the real conditions.</li>
      <li><strong>Written scope.</strong> You receive the areas, tasks, frequency and price.</li>
      <li><strong>Documented quality.</strong> The work is inspected against the scope.</li>
      <li><strong>One accountable owner.</strong> The founder remains your escalation point.</li>
    </ul>
  </div>
</div>

<div class="grid-2 mt-10">
  <div>
    <h2 class="sm">Why facilities choose Sparkling Standard</h2>
    <ul class="checks checks--tight">
      <li><strong>Owner-operated accountability.</strong> Hayli learned the trade in a family-owned cleaning business, worked for established local cleaning companies, and inspected cleaning quality before founding Sparkling Standard. Commercial scopes are reviewed by the owner.</li>
      <li><strong>A scope you can hold us to.</strong> The agreement separates routine work, periodic detail and separately quoted work. Vague promises are replaced with a written standard.</li>
      <li><strong>Quality and terms that are clear.</strong> Inspections use defined criteria and a corrective-action log; commercial invoices are issued monthly with Net 15 terms.</li>
    </ul>
  </div>
  <div class="card card--cream">
    <h3>Qualifications</h3>
    <table class="table table--plain table--compact" style="margin-top:0.02in;">
      <tbody>
        <tr><td>Legal entity</td><td>${FACTS.legal}, Florida LLC</td></tr>
        <tr><td>General liability</td><td>${FACTS.gl}</td></tr>
        <tr><td>Workers&rsquo; comp</td><td>Active coverage</td></tr>
        <tr><td>Certificates</td><td>Available upon request; additional-insured wording reviewed per vendor program</td></tr>
      </tbody>
    </table>
    <p class="tiny muted mt-04">Coverage is subject to the policy terms, conditions, exclusions and limits. A certificate is evidence of insurance, not a contract. Sparkling Standard does not represent itself as bonded.</p>
  </div>
</div>

<div class="mt-10">
  ${contactBand(true)}
</div>
`,
  );

const capabilityDoc = () => [capabilityPage()];

// ---------------------------------------------------------------- Document B: commercial scope

const scopePage1 = () =>
  page(
    'Commercial Scope of Work',
    'Customer-facing document',
    `
${sectionLabel('Scope of work')}
<h1 class="sm">Commercial Cleaning Scope of Work</h1>
<p class="lead">A practical baseline for the facility-specific scope we build together after the walkthrough.</p>
<div class="rule"></div>
<div class="grid-2 grid-2--wide">
  <div>
    <p>Commercial cleaning is not one generic list repeated at every address. A facility has its own finishes, traffic patterns, restroom counts, operating hours and access rules. The scope must reflect those facts.</p>
    <p>This document explains the areas we plan, the tasks we use and the frequency categories we apply. It is a planning baseline, not a substitute for the signed scope. <strong>The included work, frequency and price are the ones written in your agreement.</strong></p>
  </div>
  <div class="callout">
    <div class="label">Scope rule</div>
    <p class="small">Every task is assigned to a frequency category. A task listed as monthly is not performed every visit. A task listed as client-specific is included only when your signed scope says so.</p>
  </div>
</div>

<h2 class="sm mt-12">Facility areas and routine focus</h2>
${table(
  ['Area', 'Routine focus', 'Typical cadence'],
  [
    ['Entrances &amp; lobbies', 'Entry glass, doors, handles, mats, visible debris, fingerprints, presentation', '<span class="pill pill--rose">Every visit</span>'],
    ['Reception areas', 'Counters, seating, waiting surfaces, high-touch points, trash', '<span class="pill pill--rose">Every visit</span>'],
    ['Offices &amp; workstations', 'Accessible desk surfaces, shared equipment exteriors, spot cleaning, floors', '<span class="pill pill--rose">Every visit</span> / <span class="pill pill--gold">Weekly</span>'],
    ['Conference rooms', 'Tables, chairs, accessible surfaces, glass, trash, reset', '<span class="pill pill--rose">Every visit</span> / <span class="pill pill--gold">Weekly</span>'],
    ['Corridors &amp; common areas', 'High-touch points, edges, corners, floors, visible marks', '<span class="pill pill--rose">Every visit</span>'],
    ['Restrooms', 'Fixtures, mirrors, partitions, dispensers, restock where included, floors, trash', '<span class="pill pill--rose">Every visit</span> / <span class="pill pill--gold">Weekly detail</span>'],
    ['Breakrooms &amp; kitchenettes', 'Counters, sinks, appliance exteriors, tables, trash, floor edges', '<span class="pill pill--rose">Every visit</span> / <span class="pill pill--gold">Weekly detail</span>'],
    ['Retail &amp; customer-facing areas', 'Display exteriors, glass, counters, fitting-room surfaces, floors', '<span class="pill pill--rose">Every visit</span> / <span class="pill pill--gold">Weekly</span>'],
    ['Interior accessible glass', 'Entry glass, interior doors, partitions and mirrors within reach', '<span class="pill pill--rose">Every visit</span> / <span class="pill pill--gold">Weekly</span>'],
    ['High-touch surfaces', 'Handles, switches, rails, shared controls, reception counters', '<span class="pill pill--rose">Every visit</span>'],
    ['Trash &amp; recycling', 'Collection, liner replacement, designated centralization', '<span class="pill pill--rose">Every visit</span>'],
    ['Hard floors', 'Dust mop, damp mop, edge attention, visible spill response', '<span class="pill pill--rose">Every visit</span> / <span class="pill pill--gold">Periodic detail</span>'],
    ['Carpeted areas', 'Vacuum traffic lanes, edges and accessible areas', '<span class="pill pill--rose">Every visit</span> / <span class="pill pill--gold">Weekly</span>'],
    ['Accessible horizontal surfaces', 'Dust and spot clean reachable ledges, frames, sills, fixtures', '<span class="pill pill--gold">Weekly</span> / <span class="pill pill--cream">Monthly</span>'],
  ],
  'table--compact',
)}

<div class="grid-2 mt-10">
  <div class="card card--cream">
    <h4>Frequency key</h4>
    <p class="small"><span class="pill pill--rose">Every visit</span> Included each scheduled service.</p>
    <p class="small"><span class="pill pill--gold">Weekly</span> Scheduled on an agreed weekly rotation.</p>
    <p class="small"><span class="pill pill--cream">Monthly</span> Scheduled less frequently; task-specific.</p>
    <p class="small"><span class="pill pill--ink">Periodic</span> Planned detail work with its own interval.</p>
    <p class="small mb-0"><span class="pill pill--cream">Client-specific</span> Included only when written into your scope.</p>
  </div>
  <div class="callout callout--rose">
    <div class="label">What this means</div>
    <p class="small">A weekly office and a monthly office do not receive the same labor. Frequency changes the work, the price and the standard. We confirm the cadence that fits your operation rather than promising every task at every visit.</p>
  </div>
</div>

<h3 class="mt-10">What the walkthrough records</h3>
<div class="grid-4" style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:0.1in;">
  <div class="card"><h4>Areas &amp; finishes</h4><p class="small mb-0">Room list, flooring, glass, special finishes and problem areas.</p></div>
  <div class="card"><h4>Restrooms &amp; fixtures</h4><p class="small mb-0">Restroom count, sinks, toilets and urinals that drive labor.</p></div>
  <div class="card"><h4>Traffic &amp; access</h4><p class="small mb-0">Operating hours, service window, access and restricted areas.</p></div>
  <div class="card"><h4>Current pain points</h4><p class="small mb-0">What is missed today, renewal timing and vendor requirements.</p></div>
</div>
`,
  );

const scopePage2 = () =>
  page(
    'Commercial Scope of Work',
    'Customer-facing document',
    `
<h2 class="sm">Task standards</h2>
<p class="small muted">These are the working definitions behind the scope. The signed scope controls which tasks apply to your facility.</p>
${table(
  ['Task', 'What good looks like', 'Typical cadence'],
  [
    ['Surface cleaning &amp; dust removal', 'Reachable horizontal surfaces are free of visible dust, smudges and debris; items are handled carefully and returned to place.', '<span class="pill pill--gold">Weekly</span> / <span class="pill pill--cream">Monthly</span>'],
    ['Spot cleaning', 'Marks, fingerprints and spills are addressed with a finish-appropriate product; no aggressive scrubbing on unknown surfaces.', '<span class="pill pill--rose">Every visit</span>'],
    ['Vacuuming', 'Traffic lanes, open floor, edges and accessible corners; cords and furniture are managed safely.', '<span class="pill pill--rose">Every visit</span> / <span class="pill pill--gold">Weekly</span>'],
    ['Damp mopping', 'Hard floors are cleaned with the appropriate product; standing water is minimized; wet-floor warnings are used.', '<span class="pill pill--rose">Every visit</span> / <span class="pill pill--gold">Weekly</span>'],
    ['Floor edge attention', 'Edges, corners and transitions are included rather than skipped around.', '<span class="pill pill--gold">Weekly</span> / <span class="pill pill--ink">Periodic</span>'],
    ['Restroom fixture cleaning', 'Sinks, toilets, urinals and surrounding surfaces are cleaned and disinfected with labeled products; mirrors and partitions are addressed.', '<span class="pill pill--rose">Every visit</span>'],
    ['Mirror &amp; accessible glass', 'Streak-free finish on mirrors and reachable interior glass; frames and sills are included where scoped.', '<span class="pill pill--rose">Every visit</span> / <span class="pill pill--gold">Weekly</span>'],
    ['Waste collection', 'Waste and recycling are collected from designated receptacles, liners are replaced, and centralization follows the site rule.', '<span class="pill pill--rose">Every visit</span>'],
    ['High-touch cleaning', 'Handles, switches, rails, shared controls and reception points are cleaned on the agreed schedule.', '<span class="pill pill--rose">Every visit</span>'],
    ['Consumable restocking', 'Only the items and par levels written into the scope; shortages are reported rather than silently substituted.', '<span class="pill pill--cream">Client-specific</span>'],
  ],
  'table--compact',
)}

<div class="grid-2 mt-10">
  <div class="card">
    <h3>Routine cleaning</h3>
    <p class="small">The recurring work that keeps the facility presentable and hygienic between detail visits: trash, high-touch points, restrooms, breakrooms, floors, visible glass and accessible surfaces.</p>
  </div>
  <div class="card card--gold">
    <h3>Periodic detail</h3>
    <p class="small">Planned work on a longer interval: edges and corners, vents and reachable frames, deeper restroom detail, floor-care cycles, interior glass and other tasks assigned to a monthly or quarterly cadence.</p>
  </div>
</div>

<h2 class="sm mt-12">Specialty and separately quoted work</h2>
<div class="grid-2">
  <div>
    <p class="small">The following work is <strong>not included in the standard scope</strong>. It is considered only when a separate written scope, capability review, equipment check and price are approved:</p>
    <ul class="checks checks--tight small">
      <li>Carpet extraction and upholstery cleaning</li>
      <li>Hard-floor stripping, sealing and restoration</li>
      <li>Pressure washing and exterior ground-level work</li>
      <li>High-access or specialty glass</li>
      <li>Event turnover and special-project cleaning</li>
      <li>Consumable-management programs</li>
    </ul>
  </div>
  <div class="callout callout--rose">
    <div class="label">Professionally declined</div>
    <p class="small">Sparkling Standard does not offer post-construction cleaning, biohazard or human-waste cleanup, sharps handling, mold remediation, infestation treatment, hazardous-chemical remediation, fire or water restoration, or work requiring specialist certification, equipment or insurance we do not hold. We will decline professionally and refer when appropriate.</p>
  </div>
</div>

<div class="grid-2 mt-12">
  <div>
    <h2 class="sm">How your scope is built</h2>
    ${numberedList([
      'Walk the facility with the person who knows its operation.',
      'Record areas, finishes, restroom and fixture counts, traffic and access.',
      'Agree frequency, service window, supplies and client-specific rules.',
      'Receive a written proposal and service agreement before the first visit.',
    ])}
  </div>
  <div class="card card--cream">
    <h3>Client-specific requirements we document</h3>
    <ul class="checks checks--tight small">
      <li>Access method, alarm and restricted areas</li>
      <li>Preferred service window and blackout periods</li>
      <li>Supplies, consumables and waste handling</li>
      <li>Security, confidentiality and sign-in rules</li>
      <li>Insurance certificates and vendor onboarding</li>
      <li>Reporting, inspection and change-order process</li>
    </ul>
    <p class="tiny muted mt-04">Medical and dental offices: ordinary cleaning of common areas only. We do not provide clinical, regulated infection-control or medical-waste services.</p>
  </div>
</div>
`,
  );

const scopeDoc = () => [scopePage1(), scopePage2()];

// ---------------------------------------------------------------- Document C: quality assurance

const qaPage1 = () =>
  page(
    'Quality Assurance',
    'Customer-facing document',
    `
${sectionLabel('Quality assurance')}
<h1 class="sm">Quality Assurance &amp; Inspection Program</h1>
<p class="lead">A clean facility is the result of a defined scope, a trained crew and a manager who checks the work.</p>
<div class="rule"></div>
<div class="grid-2 grid-2--wide">
  <div>
    <p>Sparkling Standard&rsquo;s quality program is built around a simple operating rule: <strong>the scope is the standard, and the inspection proves it.</strong> Each facility has a written scope, a task checklist and an inspection record. Exceptions are documented, corrected and closed.</p>
    <p>The program is organized around management principles reflected in ISSA CIMS &mdash; customer requirements, service delivery, human resources, health and safety, environmental stewardship and management accountability. Sparkling Standard does not claim ISSA or CIMS certification. We use the principles; we do not misrepresent a credential.</p>
  </div>
  <div class="callout">
    <div class="label">Quality commitment</div>
    <p class="small">We will inspect against the agreed scope, record what we find, correct verified misses at no additional charge, and tell you plainly when something is outside the scope or requires a change order.</p>
  </div>
</div>

<h2 class="sm mt-12">The quality cycle</h2>
<div class="step-grid">
  ${[
    ['Facility walkthrough', 'Document expectations, surfaces, access and problem areas.'],
    ['Site-specific scope', 'Write the areas, tasks, frequency and exclusions.'],
    ['Employee briefing', 'Review the site scope, access rules and special instructions.'],
    ['Consistent execution', 'Perform the approved scope with the agreed products and equipment.'],
    ['Cleaner self-inspection', 'Check the assigned areas before leaving the site.'],
    ['Lead verification', 'A lead or designated supervisor checks the completed work.'],
    ['Recorded exceptions', 'Log the location, issue, severity and evidence.'],
    ['Client feedback', 'Capture concerns through the account contact.'],
    ['Corrective action', 'Assign the correction, owner and due date.'],
    ['Reinspection &amp; closure', 'Verify the correction and close the record.'],
    ['Management review', 'Review trends, repeat issues and scope changes.'],
  ]
    .map(
      ([title, body], index) => `<div class="step"><div class="step-num">${index + 1}</div><div class="step-body"><strong>${title}</strong><span>${body}</span></div></div>`,
    )
    .join('')}
</div>

<h2 class="sm mt-12">What we inspect</h2>
${table(
  ['Area', 'Inspection standard', 'Method', 'Evidence'],
  [
    ['Restrooms', 'Fixtures, mirrors, partitions, dispensers and floors are clean; no visible soil, residue or odor; consumables match the scope.', 'Visual + touch check', 'Checklist, exception note, photo if needed'],
    ['Floors', 'Visible debris, spills and traffic soil are removed; edges and corners are addressed; no standing water or tripping hazard.', 'Visual walk-through', 'Checklist, exception note'],
    ['Glass &amp; mirrors', 'Streak-free finish; frames and sills addressed where scoped; no fingerprints on entry glass.', 'Visual + light-angle check', 'Checklist, exception note'],
    ['Dust &amp; visible debris', 'Accessible horizontal surfaces are free of visible dust and debris; items are returned to place.', 'Visual + touch check', 'Checklist, exception note'],
    ['High-touch surfaces', 'Handles, switches, rails, shared controls and reception points are cleaned on the agreed schedule.', 'Visual + touch check', 'Checklist'],
    ['Waste removal', 'Receptacles are emptied, liners replaced, and waste is centralized per the site rule.', 'Visual check', 'Checklist'],
    ['Breakrooms', 'Counters, sinks, appliance exteriors, tables and floors are clean; no visible residue or debris.', 'Visual + touch check', 'Checklist, exception note'],
    ['Entrances &amp; presentation', 'Entry doors, glass, mats and reception areas present a clean, professional first impression.', 'Visual check', 'Checklist'],
    ['Security &amp; closeout', 'Doors, windows, lights and access devices are left per the site rule; no unsecured area is left behind.', 'Closeout check', 'Checklist, incident note if needed'],
  ],
  'table--compact',
)}
`,
  );

const qaPage2 = () =>
  page(
    'Quality Assurance',
    'Customer-facing document',
    `
<h2 class="sm">Inspection method</h2>
<div class="grid-2">
  <div>
    <ul class="checks checks--tight small">
      <li>Inspect in normal lighting, at the time the area is handed back.</li>
      <li>Use the site checklist; do not inspect from memory.</li>
      <li>Touch high-touch points and reachable surfaces, not only look at them.</li>
      <li>Record the location, issue and a photograph when the exception is visual.</li>
      <li>Score each item; do not average away a critical failure.</li>
    </ul>
  </div>
  <div class="card card--cream">
    <h4>Evidence required</h4>
    <ul class="checks checks--tight small">
      <li>Completed inspection checklist with date, time and inspector</li>
      <li>Exception notes with location and severity</li>
      <li>Corrective-action record with owner and due date</li>
      <li>Reinspection result and closure signature</li>
      <li>Client feedback record when a concern is reported</li>
    </ul>
  </div>
</div>

<h2 class="sm mt-12">Scoring</h2>
<div class="grid-2">
  <div>
    ${table(
      ['Result', 'Definition', 'Score'],
      [
        ['Pass', 'Meets the approved scope; no correction needed.', '2'],
        ['Needs correction', 'A visible miss or incomplete task; correctable without a scope change.', '1'],
        ['Fail', 'Material scope failure, repeated miss, or unsafe condition.', '0'],
        ['Not applicable', 'Task is not part of this facility&rsquo;s scope or area is inaccessible.', 'Excluded'],
      ],
      'table--compact',
    )}
    <p class="tiny muted mt-04">Weighted score = earned points &divide; available points &times; 100. Not-applicable items are removed from both the numerator and denominator.</p>
  </div>
  <div>
    ${table(
      ['Inspection area', 'Weight'],
      [
        ['Restrooms', '20%'],
        ['Floors', '15%'],
        ['Dust &amp; visible debris', '15%'],
        ['Glass &amp; mirrors', '10%'],
        ['High-touch surfaces', '10%'],
        ['Waste removal', '10%'],
        ['Breakrooms', '10%'],
        ['Entrances &amp; presentation', '5%'],
        ['Security &amp; closeout', '5%'],
      ],
      'table--compact',
    )}
  </div>
</div>

<h2 class="sm mt-12">Quality targets and corrective action</h2>
${table(
  ['Weighted score', 'Status', 'Required action'],
  [
    ['90&ndash;100%', '<span class="pill pill--rose">Pass</span>', 'Close the inspection; note any minor observations for the next visit.'],
    ['80&ndash;89.9%', '<span class="pill pill--gold">Needs correction</span>', 'Correct the identified items and reinspect at the next scheduled service or sooner.'],
    ['Below 80%', '<span class="pill pill--ink">Fail</span>', 'Correct the identified items and reinspect within one business day; review the site plan with the account contact.'],
    ['Any critical defect', '<span class="pill pill--ink">Critical</span>', 'A safety, security or material scope failure is escalated immediately and cannot be hidden by a high weighted average.'],
  ],
  'table--compact',
)}

<div class="grid-2 mt-10">
  <div class="card">
    <h3>Corrective-action sequence</h3>
    <ol class="steps" style="margin-left:0;">
      <li>Record the issue, location and severity.</li>
      <li>Contain any safety or security risk immediately.</li>
      <li>Assign the correction and a due date.</li>
      <li>Correct the work and document the result.</li>
      <li>Reinspect and close the record.</li>
      <li>Review repeat issues with the account contact.</li>
    </ol>
  </div>
  <div class="card card--gold">
    <h3>Proposed response standard</h3>
    <p class="small">These are the targets we propose for commercial accounts. Final response times are confirmed in the service agreement.</p>
    <table class="table table--plain table--compact">
      <tbody>
        <tr><td>Concern acknowledged</td><td>Within one business day</td></tr>
        <tr><td>Non-critical correction</td><td>By the next scheduled service or sooner</td></tr>
        <tr><td>Safety or security issue</td><td>Immediately, before the site is left when possible</td></tr>
        <tr><td>Reinspection</td><td>Within one business day after correction</td></tr>
      </tbody>
    </table>
  </div>
</div>

<div class="callout mt-10">
  <div class="label">Client feedback &amp; management review</div>
  <p class="small">The account contact can report a concern directly. The issue is logged, corrected and closed. The owner reviews inspection scores, repeat exceptions and scope-change requests so the program improves instead of repeating the same miss.</p>
</div>

<div class="grid-2 mt-08">
  <div class="card card--cream">
    <h3>Proposed inspection frequency</h3>
    <p class="small">For a new account, we propose inspecting every service during the first 30 days, then weekly or monthly based on risk, traffic and history. The final frequency is written into the agreement.</p>
  </div>
  <div class="card card--cream">
    <h3>Records available to you</h3>
    <p class="small">The account contact may request the inspection record, exception log and corrective-action closure for any service. Records are retained with the account file.</p>
  </div>
</div>
`,
  );

const qaDoc = () => [qaPage1(), qaPage2()];

// ---------------------------------------------------------------- Document D: safety and security

const safetyPage = () =>
  page(
    'Safety &amp; Security',
    'Customer-facing document',
    `
${sectionLabel('Safety, security &amp; personnel')}
<h1 class="sm">Safety, Security &amp; Personnel Standards</h1>
<p class="lead">A cleaning program is only professional if it protects people, property and access.</p>
<div class="rule"></div>
<p>Sparkling Standard assigns personnel only after onboarding, facility orientation and a task briefing. The standards below apply to every commercial account; site-specific rules are documented during onboarding and before the first visit.</p>

<div class="grid-2 mt-08">
  <div class="card">
    <h3>Personnel &amp; site orientation</h3>
    <ul class="checks checks--tight small">
      <li>Onboarding before independent work</li>
      <li>Facility orientation and task briefing before the first visit</li>
      <li>Site-specific rules documented and acknowledged</li>
      <li>Specialized screening or training documented before assignment when required</li>
      <li>Clear escalation contact for the crew</li>
    </ul>
  </div>
  <div class="card">
    <h3>Chemical &amp; equipment safety</h3>
    <ul class="checks checks--tight small">
      <li>Products used according to the manufacturer&rsquo;s label; SDS maintained</li>
      <li>Containers labeled; dilution measured, never guessed</li>
      <li>Appropriate personal protective equipment</li>
      <li>Equipment inspected; surface-compatible methods used</li>
      <li>Wet-floor warnings; dedicated tools and cloths by area</li>
    </ul>
  </div>
  <div class="card">
    <h3>Access, key control &amp; confidentiality</h3>
    <ul class="checks checks--tight small">
      <li>Access authorized in writing before the first visit</li>
      <li>Keys, fobs, badges and codes logged and controlled</li>
      <li>Lost credentials reported immediately; closeout check completed</li>
      <li>Client information and private documents protected</li>
      <li>Client property handled only as the scope requires</li>
    </ul>
  </div>
  <div class="card">
    <h3>Incident &amp; emergency response</h3>
    <ul class="checks checks--tight small">
      <li>Damage and incidents reported to the account contact</li>
      <li>Immediate containment of a safety or security risk</li>
      <li>Employee injury reporting and escalation</li>
      <li>Written incident record and corrective action</li>
      <li>Lone-worker check-in and emergency contact on file</li>
    </ul>
  </div>
</div>

<div class="callout callout--rose mt-10">
  <div class="label">Honest limitations</div>
  <p class="small">We do not claim universal background screening, certifications or specialized capabilities we do not hold. If your vendor program requires screening, clinical infection control, biohazard response, sharps handling or another specialty, tell us before the walkthrough so we can confirm whether we can meet the requirement or decline professionally.</p>
</div>

<div class="callout mt-08">
  <div class="label">Site-specific requirements</div>
  <p class="small">Access, alarm, restricted areas, sign-in, key custody, parking, security escorts, supply responsibility and emergency contacts are recorded in the facility profile and reviewed with the crew before service begins.</p>
</div>

<div class="grid-2 mt-08">
  <div class="card">
    <h3>What we need from your site</h3>
    <ul class="checks checks--tight small">
      <li>Written access authorization and alarm instructions</li>
      <li>Restricted areas and rooms not to enter</li>
      <li>Current SDS for any client-supplied product</li>
      <li>Emergency contact and after-hours escalation</li>
    </ul>
  </div>
  <div class="card card--gold">
    <h3>How we report an incident</h3>
    <p class="small">We notify the account contact, contain any immediate risk, document what happened, assign a corrective action and review the record with the owner.</p>
  </div>
</div>

<div class="contact-band mt-10">
  <div>
    <div class="phone">${FACTS.phone}</div>
    <div class="line"><strong>${FACTS.email}</strong> &middot; ${FACTS.site}</div>
    <div class="line">${FACTS.hours}</div>
  </div>
  ${qrBlock('Scan to request a walkthrough')}
</div>
`,
  );

const safetyInternalPage = () =>
  page(
    'Internal Safety Checklist',
    'Internal implementation',
    `
${sectionLabel('Internal implementation checklist')}
<h1 class="xs">Safety &amp; Security Implementation Checklist</h1>
<p class="lead">Use this checklist before assigning a new commercial account. It is internal and is not part of the customer-facing packet.</p>
<div class="rule"></div>
<div class="grid-2">
  <div class="card">
    <h3>Onboarding &amp; training</h3>
    <ul class="checks checks--tight small">
      <li>Employee onboarding completed</li>
      <li>Chemical handling and SDS orientation completed</li>
      <li>PPE issued and fit/use explained</li>
      <li>Equipment use and inspection reviewed</li>
      <li>Site orientation and task briefing completed</li>
      <li>Special client screening/training documented before assignment</li>
      <li>Emergency contact and lone-worker check-in recorded</li>
    </ul>
  </div>
  <div class="card">
    <h3>Site setup</h3>
    <ul class="checks checks--tight small">
      <li>Access authorization signed and filed</li>
      <li>Key/fob/badge custody logged</li>
      <li>Alarm procedure documented</li>
      <li>Restricted areas identified</li>
      <li>Wet-floor and hazard controls available</li>
      <li>Supply and consumable responsibility confirmed</li>
      <li>Incident and escalation contacts recorded</li>
    </ul>
  </div>
  <div class="card">
    <h3>Chemical &amp; equipment control</h3>
    <ul class="checks checks--tight small">
      <li>Current SDS available for every product used</li>
      <li>Secondary containers labeled</li>
      <li>Dilution instructions posted or recorded</li>
      <li>Products stored securely and separately</li>
      <li>Equipment inspected; damaged items removed</li>
      <li>Surface compatibility confirmed for specialty finishes</li>
      <li>Dedicated tools/cloths by area; restroom tools kept out of breakrooms</li>
      <li>No unapproved client product used</li>
    </ul>
  </div>
  <div class="card">
    <h3>Service-day controls</h3>
    <ul class="checks checks--tight small">
      <li>Crew knows the scope and exclusions</li>
      <li>Wet-floor signs placed where needed</li>
      <li>Chemicals never left unattended</li>
      <li>Client property protected and returned</li>
      <li>Restricted areas not entered</li>
      <li>End-of-service security check completed</li>
      <li>Exceptions and incidents reported</li>
    </ul>
  </div>
</div>

<div class="grid-2 mt-10">
  <div class="callout">
    <div class="label">Owner verification</div>
    <p class="small">Do not claim background screening, certification, specialized infection control, biohazard response or a bond unless the actual record or certificate exists. A policy is not a completed training record.</p>
  </div>
  <div class="callout callout--rose">
    <div class="label">Stop-work conditions</div>
    <p class="small">Stop and escalate for unsafe access, unknown chemical exposure, sharps, human waste, mold, infestation, structural damage, electrical hazard, aggressive animals, or any task outside the approved scope and capability.</p>
  </div>
</div>

<div class="card card--cream mt-10">
  <h3>Incident record fields</h3>
  <p class="small">Date/time &middot; facility &middot; person reporting &middot; area &middot; what happened &middot; immediate action &middot; injury or property damage &middot; client notified &middot; corrective action &middot; owner review &middot; closure date.</p>
</div>

<h3 class="mt-10">Training verification record</h3>
${table(
  ['Training area', 'Employee', 'Date completed', 'Verified by'],
  [
    ['Chemical handling and SDS', '', '', ''],
    ['PPE use and fit', '', '', ''],
    ['Equipment use and inspection', '', '', ''],
    ['Site orientation and task briefing', '', '', ''],
    ['Emergency and incident procedures', '', '', ''],
  ],
  'table--compact table--form',
)}
`,
  );

const safetyDoc = () => [safetyPage()];

// ---------------------------------------------------------------- Document E: onboarding

const onboardingPage1 = () =>
  page(
    'Commercial Onboarding',
    'Customer-facing document',
    `
${sectionLabel('Commercial onboarding')}
<h1 class="sm">Commercial Onboarding &amp; What to Expect</h1>
<p class="lead">A straightforward path from the first conversation to a clean, inspected facility.</p>
<div class="rule"></div>
<div class="grid-2 grid-2--wide">
  <div>
    <p>We do not ask a facility to commit from a phone call. The walkthrough exists to see the space honestly, and the written proposal exists to make the scope and price clear before anything is scheduled.</p>
    <p>Once the proposal is accepted and the agreement is signed, we confirm access, schedule the service and complete the first quality inspection. The account then moves into a recurring rhythm with a 30-day review.</p>
  </div>
  <div class="callout">
    <div class="label">What makes this easy</div>
    <ul class="checks checks--tight small">
      <li>One owner-reviewed scope and price</li>
      <li>Electronic agreement and signature</li>
      <li>Access and insurance handled before the first visit</li>
      <li>Monthly invoice with Net 15 terms</li>
      <li>A named account contact for questions</li>
    </ul>
  </div>
</div>

<h2 class="sm mt-12">The onboarding path</h2>
<div class="grid-2">
  <div>
    ${numberedList([
      '<strong>Initial inquiry.</strong> You contact us or scan the commercial QR. We learn the facility type, location and decision-maker.',
      '<strong>Facility walkthrough.</strong> We walk the space, record conditions, count restrooms/fixtures, note flooring and access, and discuss your current arrangement.',
      '<strong>Written proposal.</strong> You receive the areas, tasks, frequency, price, tax treatment and payment terms in writing.',
      '<strong>Scope review.</strong> We answer questions and adjust the written scope before acceptance. No verbal side promises.',
      '<strong>Client acceptance.</strong> You approve the proposal and the final scope.',
      '<strong>Electronic agreement.</strong> The agreement packet is sent for electronic signature and retained with the executed copy.',
    ])}
  </div>
  <div>
    ${numberedList([
      '<strong>Access &amp; security.</strong> We document the access method, alarm, restricted areas and key/fob custody before the first visit.',
      '<strong>Insurance delivery.</strong> We provide the certificate your vendor program requires, including additional-insured wording when carrier-approved.',
      '<strong>Service commencement.</strong> The crew is briefed on the site-specific scope and completes the first service.',
      '<strong>Quality verification.</strong> The first service is inspected against the scope; exceptions are recorded and corrected.',
      '<strong>Recurring invoicing.</strong> Commercial invoices are issued monthly with Net 15 terms and clear payment instructions.',
      '<strong>Ongoing review.</strong> We review quality, scope changes and the 30-day account check with your contact.',
    ])}
  </div>
</div>

<div class="callout mt-10">
  <div class="label">Important distinction</div>
  <p class="small">Commercial service is not set up for instant public online checkout. The written proposal and signed agreement come first. Eligible issued invoices may include a secure online payment link, but the commercial relationship is confirmed through the proposal and agreement process.</p>
</div>

<div class="grid-2 mt-12">
  <div class="card card--cream">
    <h3>What happens at the walkthrough</h3>
    <ul class="checks checks--tight small">
      <li>We walk every area you want included.</li>
      <li>We record restrooms, fixtures, flooring and glass.</li>
      <li>We note traffic, access and current pain points.</li>
      <li>We discuss frequency, timing and vendor requirements.</li>
      <li>We explain what is outside the standard scope.</li>
    </ul>
  </div>
  <div class="card card--gold">
    <h3>What you receive</h3>
    <ul class="checks checks--tight small">
      <li>A written scope with areas and tasks.</li>
      <li>A clear frequency and service window.</li>
      <li>A price with tax treatment and payment terms.</li>
      <li>An electronic agreement for signature.</li>
      <li>A named contact for questions and changes.</li>
    </ul>
  </div>
</div>

<div class="mt-16" style="border-top:0.02in solid var(--champagne-500); padding-top:0.13in;">
  <p style="font-family:var(--font-display); font-style:italic; font-size:15pt; line-height:1.25; color:var(--rose-700); max-width:5.9in;">&ldquo;Commercial cleaning is a promise kept visit after visit. The scope is the standard; the inspection is the proof.&rdquo;</p>
  <p class="small muted mt-06">${FACTS.founder}, ${FACTS.founderRole}</p>
</div>
`,
  );

const onboardingPage2 = () =>
  page(
    'Commercial Onboarding',
    'Customer-facing document',
    `
<h2 class="sm">What we need from you</h2>
<div class="grid-3">
  <div class="card">
    <h3>Facility facts</h3>
    <ul class="checks checks--tight small">
      <li>Address and suite/unit</li>
      <li>Cleanable square footage</li>
      <li>Room and area list</li>
      <li>Flooring and finish types</li>
      <li>Restroom and fixture counts</li>
    </ul>
  </div>
  <div class="card">
    <h3>Operating rules</h3>
    <ul class="checks checks--tight small">
      <li>Preferred days and service window</li>
      <li>Access method and alarm procedure</li>
      <li>Restricted areas</li>
      <li>Security and sign-in rules</li>
      <li>Parking and loading instructions</li>
    </ul>
  </div>
  <div class="card">
    <h3>Business details</h3>
    <ul class="checks checks--tight small">
      <li>Legal business name</li>
      <li>Authorized signer and title</li>
      <li>Billing contact and email</li>
      <li>Vendor/insurance requirements</li>
      <li>Purchase order or reference</li>
    </ul>
  </div>
</div>

<h2 class="sm mt-12">How the account runs</h2>
<div class="grid-2">
  <div>
    ${table(
      ['Topic', 'Standard'],
      [
        ['Service window', 'Scheduled within published hours, 7:00 a.m. &ndash; 7:00 p.m., seven days a week; exact timing agreed at the walkthrough.'],
        ['Communication', 'One primary facility contact and one billing contact; written change requests for scope changes.'],
        ['Quality', 'Documented inspection against the approved scope; exceptions and corrective actions recorded.'],
        ['Billing', 'Monthly invoice by email with Net 15 terms and payment instructions.'],
        ['Changes', 'New areas, frequencies or one-time work are quoted and authorized before performed.'],
        ['Review', 'A 30-day account review, then periodic reviews as agreed.'],
      ],
      'table--compact',
    )}
  </div>
  <div class="card card--gold">
    <h3>What we will not do</h3>
    <ul class="checks checks--tight small">
      <li>Quote a commercial facility from a phone call without a scope.</li>
      <li>Add work without a written change authorization.</li>
      <li>Promise specialty work outside our capability.</li>
      <li>Use a client&rsquo;s product without approval and SDS where applicable.</li>
      <li>Represent the company as bonded or certified when it is not.</li>
    </ul>
  </div>
</div>

<div class="grid-2 mt-12">
  <div class="callout">
    <div class="label">First 30 days</div>
    <p class="small">First service completed and inspected &middot; exceptions corrected &middot; access and security confirmed &middot; invoice delivered &middot; account review scheduled.</p>
  </div>
  <div class="callout callout--rose">
    <div class="label">Your next step</div>
    <p class="small">Call ${FACTS.phone}, email ${FACTS.email}, or scan the QR code to request a walkthrough. We will confirm a time that fits your operation.</p>
  </div>
</div>

<h3 class="mt-10">Communication &amp; escalation</h3>
${table(
  ['Topic', 'Who to contact', 'Expected response'],
  [
    ['Routine scheduling or scope question', 'Your named account contact', 'Reply within one business day'],
    ['Quality concern', 'Your account contact', 'Acknowledged within one business day; correction scheduled'],
    ['Safety or security issue', 'Account contact and owner', 'Immediate escalation'],
    ['Invoice or billing question', `${FACTS.email}`, 'Reply within one business day'],
    ['Access or key issue', 'Account contact and owner', 'Same day when the site is affected'],
  ],
  'table--compact',
)}

<div class="grid-2 mt-10">
  <div class="card card--cream">
    <h3>Insurance &amp; vendor onboarding</h3>
    <p class="small">We provide the certificate your vendor program requires, including the legal certificate holder and additional-insured wording. Coverage limits are $1,000,000 per occurrence and $2,000,000 general aggregate for general liability, with workers&rsquo; compensation active. Certificates are subject to the carrier&rsquo;s policy terms.</p>
  </div>
  <div class="card card--gold">
    <h3>What we will not do</h3>
    <p class="small">We will not begin service without a signed scope and access authorization, add work without a written change authorization, or promise a response time or specialty capability that the account agreement and our capability do not support.</p>
  </div>
</div>

<div class="contact-band mt-10">
  <div>
    <div class="phone">${FACTS.phone}</div>
    <div class="line"><strong>${FACTS.email}</strong> &middot; ${FACTS.site}</div>
    <div class="line">${FACTS.hours}</div>
  </div>
  ${qrBlock('Scan to request a walkthrough')}
</div>
`,
  );

const onboardingDoc = () => [onboardingPage1(), onboardingPage2()];

// ---------------------------------------------------------------- Document F: insurance and vendor qualifications

const insurancePage = () =>
  page(
    'Insurance &amp; Vendor Qualifications',
    'Customer-facing document',
    `
${sectionLabel('Insurance &amp; vendor qualifications')}
<h1 class="sm">Insurance &amp; Vendor Qualification Sheet</h1>
<p class="lead">The owner-confirmed company information a purchasing or property-management team needs to begin vendor review.</p>
<div class="rule"></div>

${table(
  ['Qualification', 'Current status'],
  [
    ['Legal entity', `${FACTS.legal} &mdash; Florida limited liability company`],
    ['Public brand', `${FACTS.brand} &mdash; &ldquo;${FACTS.slogan}&rdquo;`],
    ['Commercial general liability', `${FACTS.gl}. Owner-confirmed active. Certificate available upon request.`],
    ['Workers&rsquo; compensation', 'Owner-confirmed active. Certificate available upon request.'],
    ['Janitorial bond', 'Not currently represented. If your vendor program requires a bond, tell us before the walkthrough so we can confirm availability.'],
    ['W-9', 'Available upon request. EIN is not published in marketing material.'],
    ['Business registration', 'Florida Articles of Organization available upon request.'],
    ['Vendor onboarding', 'We complete client vendor forms and provide certificates with the certificate holder and additional-insured wording your program requires, subject to carrier approval.'],
  ],
  'table--compact',
)}

<h2 class="sm mt-08">Documents we can provide</h2>
<div class="grid-2">
  <div class="card">
    <h3>Insurance &amp; tax</h3>
    <ul class="checks checks--tight small">
      <li>Certificate of general liability insurance</li>
      <li>Certificate of workers&rsquo; compensation insurance</li>
      <li>W-9 (released directly to the client)</li>
      <li>Additional-insured endorsement when required and carrier-approved</li>
    </ul>
  </div>
  <div class="card">
    <h3>Business &amp; vendor</h3>
    <ul class="checks checks--tight small">
      <li>Florida Articles of Organization</li>
      <li>Completed client vendor packet</li>
      <li>Service scope and signed agreement</li>
    </ul>
  </div>
</div>

<h2 class="sm mt-08">How to request qualification documents</h2>
<p>Contact ${FACTS.email} or call ${FACTS.phone}. Tell us the legal name of the certificate holder, the required additional-insured wording, the vendor portal or form you use, and the deadline.</p>

<div class="grid-2 mt-08">
  <div class="callout">
    <div class="label">Coverage note</div>
    <p class="small">Coverage is subject to the terms, conditions, exclusions and limits of the applicable policy. A certificate is evidence of insurance, not a contract.</p>
  </div>
  <div class="callout callout--rose">
    <div class="label">Bonding note</div>
    <p class="small">Sparkling Standard does not represent itself as bonded. A janitorial bond is under consideration and is not currently claimed. If a bond is mandatory, disclose that before the walkthrough.</p>
  </div>
</div>

<h3 class="mt-08">Typical vendor review checklist</h3>
${table(
  ['Review item', 'What we provide'],
  [
    ['Certificate holder', 'The exact legal name and address your vendor record requires.'],
    ['Additional insured', 'Endorsement requested when required and approved by the carrier.'],
    ['W-9', 'Released directly to the client through a secure channel; EIN not published.'],
    ['Safety &amp; quality', 'Written safety, chemical, access, incident, inspection and corrective-action standards.'],
  ],
  'table--compact',
)}

<div class="contact-band contact-band--compact mt-08">
  <div>
    <div class="phone">${FACTS.phone}</div>
    <div class="line"><strong>${FACTS.email}</strong> &middot; ${FACTS.site}</div>
    <div class="line">${FACTS.hours}</div>
  </div>
  ${qrBlock('Request vendor documents')}
</div>
`,
  );

const insuranceDoc = () => [insurancePage()];

// ---------------------------------------------------------------- Document G: walkthrough form

const walkthroughPage1 = () =>
  page(
    'Commercial Walkthrough Form',
    'Internal use',
    `
${sectionLabel('Internal walkthrough form')}
<h1 class="xs">Commercial Walkthrough &amp; Onboarding Record</h1>
<p class="small muted">Complete during the visit. This is an internal working record, not a customer contract. Do not enter real prospect data into the repository or any public system.</p>
<div class="rule"></div>

<div class="form-section">
  <h3>1. Business &amp; contacts</h3>
  <div class="form-grid">
    <div class="field"><label>Business legal name</label><div class="line"></div></div>
    <div class="field"><label>DBA / public name</label><div class="line"></div></div>
    <div class="field"><label>Facility type</label><div class="line"></div></div>
    <div class="field"><label>Website</label><div class="line"></div></div>
    <div class="field"><label>Facility address</label><div class="line"></div></div>
    <div class="field"><label>Suite / unit / floor</label><div class="line"></div></div>
  </div>
  <div class="form-grid form-grid--3 mt-06">
    <div class="field"><label>Decision-maker name</label><div class="line"></div></div>
    <div class="field"><label>Title</label><div class="line"></div></div>
    <div class="field"><label>Email</label><div class="line"></div></div>
    <div class="field"><label>Direct phone</label><div class="line"></div></div>
    <div class="field"><label>Facility contact</label><div class="line"></div></div>
    <div class="field"><label>Billing contact</label><div class="line"></div></div>
    <div class="field"><label>Authorized signer</label><div class="line"></div></div>
    <div class="field"><label>Signer title</label><div class="line"></div></div>
    <div class="field"><label>Purchasing / vendor contact</label><div class="line"></div></div>
  </div>
</div>

<div class="form-section">
  <h3>2. Facility profile</h3>
  <div class="form-grid form-grid--4">
    <div class="field"><label>Cleanable sq ft</label><div class="line"></div></div>
    <div class="field"><label>Floors / levels</label><div class="line"></div></div>
    <div class="field"><label>Restrooms</label><div class="line"></div></div>
    <div class="field"><label>Breakrooms / kitchens</label><div class="line"></div></div>
    <div class="field"><label>Sinks</label><div class="line"></div></div>
    <div class="field"><label>Toilets</label><div class="line"></div></div>
    <div class="field"><label>Urinals</label><div class="line"></div></div>
    <div class="field"><label>High-touch density</label><div class="line"></div></div>
  </div>
  <div class="field mt-06"><label>Flooring types (check all)</label>
    <div class="check-row">
      <span class="check"><span class="box"></span>Carpet</span>
      <span class="check"><span class="box"></span>Tile</span>
      <span class="check"><span class="box"></span>LVT / vinyl</span>
      <span class="check"><span class="box"></span>VCT</span>
      <span class="check"><span class="box"></span>Concrete</span>
      <span class="check"><span class="box"></span>Wood</span>
      <span class="check"><span class="box"></span>Other</span>
    </div>
  </div>
  <div class="field mt-06"><label>Glass, entrances, special finishes or problem areas</label><div class="line line--tall"></div></div>
</div>

<div class="form-section">
  <h3>3. Current arrangement &amp; desired service</h3>
  <div class="form-grid form-grid--3">
    <div class="field"><label>Current provider</label><div class="line"></div></div>
    <div class="field"><label>Current frequency</label><div class="line"></div></div>
    <div class="field"><label>Current monthly cost (if disclosed)</label><div class="line"></div></div>
    <div class="field"><label>Contract start</label><div class="line"></div></div>
    <div class="field"><label>Renewal / expiration</label><div class="line"></div></div>
    <div class="field"><label>Desired frequency</label><div class="line"></div></div>
    <div class="field"><label>Preferred days</label><div class="line"></div></div>
    <div class="field"><label>Preferred hours / window</label><div class="line"></div></div>
    <div class="field"><label>Proposal deadline</label><div class="line"></div></div>
  </div>
  <div class="field mt-06"><label>Areas of dissatisfaction with the current arrangement</label><div class="line" style="height:0.5in;"></div></div>
  <div class="field mt-06"><label>Current scope notes / what is included today</label><div class="line" style="height:0.42in;"></div></div>
  <div class="check-row mt-06">
    <span class="check"><span class="box"></span>Photos taken with permission</span>
    <span class="check"><span class="box"></span>No photos taken</span>
    <span class="check"><span class="box"></span>Photos requested by owner</span>
  </div>
</div>
`,
  );

const walkthroughPage2 = () =>
  page(
    'Commercial Walkthrough Form',
    'Internal use',
    `
<div class="form-section">
  <h3>4. Access, security &amp; site rules</h3>
  <div class="form-grid form-grid--2">
    <div class="field"><label>Access method</label><div class="line"></div></div>
    <div class="field"><label>Alarm / disarm procedure</label><div class="line"></div></div>
    <div class="field"><label>Key / fob / badge custody</label><div class="line"></div></div>
    <div class="field"><label>Restricted areas</label><div class="line"></div></div>
    <div class="field"><label>Sign-in / security escort</label><div class="line"></div></div>
    <div class="field"><label>Parking / loading / entry</label><div class="line"></div></div>
  </div>
  <div class="field mt-06"><label>Special site rules, blackout periods, events or safety requirements</label><div class="line line--tall"></div></div>
</div>

<div class="form-section">
  <h3>5. Supplies, consumables &amp; waste</h3>
  <div class="check-row">
    <span class="check"><span class="box"></span>Company supplies</span>
    <span class="check"><span class="box"></span>Client supplies</span>
    <span class="check"><span class="box"></span>Mixed / defined by scope</span>
  </div>
  <div class="field mt-06"><label>Consumables and par levels</label><div class="line line--tall"></div></div>
  <div class="form-grid mt-06">
    <div class="field"><label>Waste handling / centralization</label><div class="line"></div></div>
    <div class="field"><label>Recycling rule</label><div class="line"></div></div>
  </div>
</div>

<div class="form-section">
  <h3>6. Vendor &amp; compliance requirements</h3>
  <div class="check-row">
    <span class="check"><span class="box"></span>COI required</span>
    <span class="check"><span class="box"></span>Additional insured</span>
    <span class="check"><span class="box"></span>W-9 required</span>
    <span class="check"><span class="box"></span>Vendor portal</span>
    <span class="check"><span class="box"></span>Background screening</span>
    <span class="check"><span class="box"></span>Site-specific training</span>
    <span class="check"><span class="box"></span>Bond required</span>
    <span class="check"><span class="box"></span>Union / labor rule</span>
  </div>
  <div class="field mt-06"><label>Exact certificate holder, additional-insured wording, portal or form</label><div class="line line--tall"></div></div>
</div>

<div class="form-section">
  <h3>7. Commercial notes</h3>
  <div class="form-grid form-grid--3">
    <div class="field"><label>Budget (only if voluntarily disclosed)</label><div class="line"></div></div>
    <div class="field"><label>Decision process</label><div class="line"></div></div>
    <div class="field"><label>Follow-up date</label><div class="line"></div></div>
  </div>
  <div class="field mt-06"><label>Owner observations: condition, scope opportunities, risks, labor estimate, crew size, recommended frequency</label><div class="line line--box" style="height:0.62in;"></div></div>
</div>

<div class="form-section">
  <h3>8. Proposal preparation (internal)</h3>
  <div class="form-grid form-grid--4">
    <div class="field"><label>Estimated labor hours / visit</label><div class="line"></div></div>
    <div class="field"><label>Crew size</label><div class="line"></div></div>
    <div class="field"><label>Recommended frequency</label><div class="line"></div></div>
    <div class="field"><label>Target price range</label><div class="line"></div></div>
  </div>
  <div class="field mt-06"><label>Scope inclusions, exclusions and assumptions for the proposal</label><div class="line line--box" style="height:0.52in;"></div></div>
</div>

<div class="form-section">
  <h3>9. Next step</h3>
  <div class="check-row">
    <span class="check"><span class="box"></span>Send written proposal</span>
    <span class="check"><span class="box"></span>Schedule follow-up</span>
    <span class="check"><span class="box"></span>Request COI / vendor packet</span>
    <span class="check"><span class="box"></span>Add to CRM</span>
    <span class="check"><span class="box"></span>Not a fit</span>
  </div>
  <div class="form-grid form-grid--3 mt-08">
    <div class="field"><label>Owner / representative</label><div class="line"></div></div>
    <div class="field"><label>Date</label><div class="line"></div></div>
    <div class="field"><label>Time</label><div class="line"></div></div>
  </div>
</div>
`,
  );

const walkthroughDoc = () => [walkthroughPage1(), walkthroughPage2()];

// ---------------------------------------------------------------- Inspection & corrective action form

const inspectionPage1 = () =>
  page(
    'Quality Inspection Form',
    'Internal use',
    `
${sectionLabel('Internal quality record')}
<h1 class="xs">Quality Inspection Record</h1>
<p class="small muted">Complete on site. Score each area, record exceptions and escalate any critical safety, security or material scope failure.</p>
<div class="rule"></div>

<div class="form-grid form-grid--3">
  <div class="field"><label>Facility</label><div class="line"></div></div>
  <div class="field"><label>Date</label><div class="line"></div></div>
  <div class="field"><label>Time</label><div class="line"></div></div>
  <div class="field"><label>Inspector</label><div class="line"></div></div>
  <div class="field"><label>Service / crew</label><div class="line"></div></div>
  <div class="field"><label>Inspection type</label><div class="line"></div></div>
</div>

<h3 class="mt-10">Scoring legend</h3>
<p class="small"><span class="pill pill--rose">Pass = 2</span> &nbsp; <span class="pill pill--gold">Needs correction = 1</span> &nbsp; <span class="pill pill--ink">Fail = 0</span> &nbsp; <span class="pill pill--cream">N/A = excluded</span></p>

${table(
  ['Area', 'Weight', 'Score (2 / 1 / 0 / NA)', 'Exceptions and location'],
  [
    ['Restrooms', '20%', '', ''],
    ['Floors', '15%', '', ''],
    ['Dust &amp; visible debris', '15%', '', ''],
    ['Glass &amp; mirrors', '10%', '', ''],
    ['High-touch surfaces', '10%', '', ''],
    ['Waste removal', '10%', '', ''],
    ['Breakrooms', '10%', '', ''],
    ['Entrances &amp; presentation', '5%', '', ''],
    ['Security &amp; closeout', '5%', '', ''],
  ],
  'table--compact table--form',
)}

<div class="grid-2 mt-08">
  <div class="card">
    <h4>Weighted score</h4>
    <div class="form-grid form-grid--3">
      <div class="field"><label>Earned points</label><div class="line"></div></div>
      <div class="field"><label>Available points</label><div class="line"></div></div>
      <div class="field"><label>Score %</label><div class="line"></div></div>
    </div>
    <p class="tiny muted mt-04">Target: 90&ndash;100% pass &middot; 80&ndash;89.9% needs correction &middot; below 80% fail &middot; any critical defect escalates regardless of average.</p>
  </div>
  <div class="card card--rose">
    <h4>Critical defect?</h4>
    <div class="check-row">
      <span class="check"><span class="box"></span>Safety</span>
      <span class="check"><span class="box"></span>Security</span>
      <span class="check"><span class="box"></span>Material scope failure</span>
      <span class="check"><span class="box"></span>None</span>
    </div>
    <div class="field mt-06"><label>Describe the critical issue and immediate action</label><div class="line line--tall"></div></div>
  </div>
</div>

<div class="field mt-08"><label>General notes / observations</label><div class="line line--box" style="height:0.55in;"></div></div>

<div class="grid-2 mt-08">
  <div class="field"><label>Inspector signature</label><div class="line" style="height:0.34in;"></div></div>
  <div class="field"><label>Account contact notified (name / time)</label><div class="line" style="height:0.34in;"></div></div>
</div>
`,
  );

const inspectionPage2 = () =>
  page(
    'Corrective Action Form',
    'Internal use',
    `
${sectionLabel('Internal quality record')}
<h1 class="xs">Corrective Action &amp; Closure Record</h1>
<p class="small muted">One record per issue. Do not close an issue until the correction has been reinspected.</p>
<div class="rule"></div>

<div class="form-grid form-grid--3">
  <div class="field"><label>Record ID</label><div class="line"></div></div>
  <div class="field"><label>Facility</label><div class="line"></div></div>
  <div class="field"><label>Date opened</label><div class="line"></div></div>
  <div class="field"><label>Area / location</label><div class="line"></div></div>
  <div class="field"><label>Severity</label><div class="line"></div></div>
  <div class="field"><label>Assigned to</label><div class="line"></div></div>
</div>

<div class="field mt-08"><label>Issue observed</label><div class="line line--box" style="height:0.55in;"></div></div>
<div class="field mt-08"><label>Root cause</label><div class="line line--box" style="height:0.42in;"></div></div>
<div class="field mt-08"><label>Immediate action / containment</label><div class="line line--box" style="height:0.42in;"></div></div>

<div class="form-grid form-grid--3 mt-08">
  <div class="field"><label>Correction due</label><div class="line"></div></div>
  <div class="field"><label>Reinspection date</label><div class="line"></div></div>
  <div class="field"><label>Reinspection result</label><div class="line"></div></div>
</div>

<div class="field mt-08"><label>Correction completed / evidence</label><div class="line line--box" style="height:0.55in;"></div></div>

<div class="grid-2 mt-10">
  <div class="card">
    <h3>Client feedback</h3>
    <div class="field"><label>Concern reported by</label><div class="line"></div></div>
    <div class="field mt-04"><label>Date / time</label><div class="line"></div></div>
    <div class="field mt-04"><label>Response and resolution</label><div class="line line--tall"></div></div>
  </div>
  <div class="card">
    <h3>Closure</h3>
    <div class="field"><label>Closed by</label><div class="line"></div></div>
    <div class="field mt-04"><label>Closure date</label><div class="line"></div></div>
    <div class="field mt-04"><label>Owner review</label><div class="line"></div></div>
    <div class="field mt-04"><label>Repeat issue? Action taken</label><div class="line line--tall"></div></div>
  </div>
</div>

<div class="callout mt-06">
  <div class="label">Management review</div>
  <p class="small">Review open records, repeat issues, inspection scores and scope-change requests. Update the site checklist or brief the crew when the same issue recurs.</p>
</div>

<div class="grid-2 mt-06">
  <div>
    <h3>Photo evidence log</h3>
    ${table(
      ['Photo', 'Area', 'Shows', 'By / time'],
      [
        ['1', '', '', ''],
        ['2', '', '', ''],
        ['3', '', '', ''],
      ],
      'table--compact table--form',
    )}
  </div>
  <div>
    <h3>Verification of correction</h3>
    ${table(
      ['Reinspection item', 'Result', 'By', 'Date'],
      [
        ['Correction matches scope', '', '', ''],
        ['No safety/security issue remains', '', '', ''],
        ['Client informed of closure', '', '', ''],
      ],
      'table--compact table--form',
    )}
  </div>
</div>
`,
  );

const inspectionDoc = () => [inspectionPage1(), inspectionPage2()];

// ---------------------------------------------------------------- Leave-behind (3 pages)

const leaveBehindPage1 = () =>
  page(
    'Commercial Leave-Behind',
    'Commercial outreach',
    `
${sectionLabel('Commercial cleaning')}
<h1>Commercial Cleaning. Exceptional Standards.</h1>
<p class="lead">A written scope, a named owner, and a standard you can inspect.</p>
<div class="rule"></div>
<div class="grid-2 grid-2--wide">
  <div>
    <p><strong>${FACTS.brand}</strong> is a locally owned, owner-operated commercial cleaning company serving ${FACTS.serviceArea}</p>
    <p>We build written scopes for offices, churches, retail, salons, gyms, medical-office common areas and property portfolios &mdash; then clean to that scope, inspect the work and communicate directly with the person responsible for the facility.</p>
    <div class="stat-grid stat-grid--4 mt-10">
      <div class="stat"><strong>Owner-led</strong><span>Founder-reviewed scopes</span></div>
      <div class="stat"><strong>$1M / $2M</strong><span>General liability</span></div>
      <div class="stat"><strong>Net 15</strong><span>Monthly invoicing</span></div>
      <div class="stat"><strong>Inspected</strong><span>Documented quality</span></div>
    </div>
  </div>
  <div class="card card--gold">
    <h3>Start with a walkthrough</h3>
    <p class="small">We walk the space, record the real conditions and send a written scope with a clear price. No instant commercial guess and no vague promise.</p>
    <div class="mt-08">${qrBlock('Scan to request a walkthrough')}</div>
  </div>
</div>

<div class="grid-3 mt-12">
  <div class="card">
    <h3>What we clean</h3>
    <ul class="checks checks--tight small">
      <li>Offices, reception and conference rooms</li>
      <li>Restrooms and breakrooms</li>
      <li>Entrances, corridors and common areas</li>
      <li>Retail and customer-facing areas</li>
      <li>Hard floors, carpet and accessible glass</li>
      <li>High-touch surfaces and trash</li>
    </ul>
  </div>
  <div class="card">
    <h3>Who we serve</h3>
    <ul class="checks checks--tight small">
      <li>Professional offices and suites</li>
      <li>Churches and fellowship facilities</li>
      <li>Retail, salons and studios</li>
      <li>Gyms and fitness facilities</li>
      <li>Medical and dental common areas</li>
      <li>Property common areas and warehouses</li>
    </ul>
  </div>
  <div class="card">
    <h3>Why us</h3>
    <ul class="checks checks--tight small">
      <li>Owner-reviewed scopes</li>
      <li>Written agreements</li>
      <li>Documented inspections</li>
      <li>Direct communication</li>
      <li>Clear exclusions</li>
      <li>Straightforward invoicing</li>
    </ul>
  </div>
</div>

<div class="grid-3 mt-12">
  <div class="card card--cream">
    <h3>Written before spoken</h3>
    <p class="small">Areas, tasks, frequency, price and exclusions are put in writing before the first visit. The signed scope is the standard, not a verbal promise.</p>
  </div>
  <div class="card card--cream">
    <h3>Checked, not assumed</h3>
    <p class="small">The work is inspected against the scope. Exceptions are recorded, corrected and closed. A critical safety or security issue is never averaged away.</p>
  </div>
  <div class="card card--cream">
    <h3>One accountable owner</h3>
    <p class="small">${FACTS.founder} remains the escalation point. You are not routed through a call center or a rotating account manager.</p>
  </div>
</div>

<h3 class="mt-12">How it starts</h3>
<div class="grid-3">
  <div class="card card--cream">
    <h4>1. Walkthrough</h4>
    <p class="small mb-0">We see the space, record the real conditions and identify what needs to be in the scope.</p>
  </div>
  <div class="card card--cream">
    <h4>2. Written scope</h4>
    <p class="small mb-0">You receive the areas, tasks, frequency, price and exclusions in writing.</p>
  </div>
  <div class="card card--cream">
    <h4>3. First service</h4>
    <p class="small mb-0">Access and agreement are confirmed, the crew is briefed, and the first service is inspected.</p>
  </div>
</div>

<div class="contact-band mt-12">
  <div>
    <div class="phone">${FACTS.phone}</div>
    <div class="line"><strong>${FACTS.email}</strong> &middot; ${FACTS.site}</div>
    <div class="line">${FACTS.hours}</div>
  </div>
  <div class="small muted" style="max-width:2.6in;">Founded by ${FACTS.founder}, who learned the trade in a family-owned cleaning business, worked for established local companies and inspected cleaning quality before starting Sparkling Standard.</div>
</div>
`,
  );

const leaveBehindPage2 = () =>
  page(
    'Commercial Leave-Behind',
    'Commercial outreach',
    `
${sectionLabel('Scope overview')}
<h2 class="sm">What a commercial scope can include</h2>
<p class="small muted">The signed scope controls what is included. This is a planning overview, not a universal promise.</p>
${table(
  ['Area', 'Routine focus', 'Cadence'],
  [
    ['Entrances &amp; lobbies', 'Doors, glass, handles, mats, visible debris, presentation', 'Every visit'],
    ['Reception &amp; offices', 'Counters, seating, accessible surfaces, high-touch points, trash', 'Every visit'],
    ['Conference rooms', 'Tables, chairs, accessible surfaces, glass, reset', 'Every visit / weekly'],
    ['Restrooms', 'Fixtures, mirrors, partitions, dispensers, floors, trash', 'Every visit'],
    ['Breakrooms', 'Counters, sinks, appliance exteriors, tables, floors', 'Every visit'],
    ['Corridors &amp; common areas', 'High-touch points, edges, corners, floors', 'Every visit'],
    ['Retail &amp; customer areas', 'Display exteriors, glass, counters, floors', 'Every visit / weekly'],
    ['Hard floors &amp; carpet', 'Vacuum, damp mop, edges, spot cleaning', 'Every visit / weekly'],
    ['Accessible glass', 'Interior doors, partitions, mirrors within reach', 'Every visit / weekly'],
    ['Horizontal surfaces', 'Reachable ledges, frames, sills and fixtures', 'Weekly / monthly'],
  ],
  'table--compact',
)}

<div class="grid-2 mt-10">
  <div class="card">
    <h3>Routine vs. periodic</h3>
    <p class="small"><strong>Routine</strong> work keeps the facility presentable between detail visits. <strong>Periodic</strong> work is planned on a longer interval and priced in the scope. The proposal separates the two so you know what happens each visit and what happens on a cycle.</p>
  </div>
  <div class="callout callout--rose">
    <div class="label">What we do not offer</div>
    <p class="small">Post-construction cleaning, biohazard or human-waste cleanup, sharps handling, mold remediation, infestation treatment, hazardous-chemical remediation, fire/water restoration, clinical infection control and work requiring specialist certification or equipment we do not hold. We decline professionally and refer when appropriate.</p>
  </div>
</div>

<div class="grid-2 mt-10">
  <div>
    <h3>Client-specific requirements we document</h3>
    <ul class="checks checks--tight small">
      <li>Access, alarm and restricted areas</li>
      <li>Preferred service window and blackout periods</li>
      <li>Supplies, consumables and waste handling</li>
      <li>Security, confidentiality and sign-in rules</li>
      <li>Insurance and vendor onboarding</li>
      <li>Reporting, inspection and change orders</li>
    </ul>
  </div>
  <div class="card card--cream">
    <h3>How the scope is built</h3>
    <ol class="steps" style="margin-left:0;">
      <li>Walk the facility with the person who knows it.</li>
      <li>Record areas, finishes, restrooms, traffic and access.</li>
      <li>Agree frequency, window, supplies and site rules.</li>
      <li>Receive a written proposal and service agreement.</li>
    </ol>
  </div>
</div>

<h3 class="mt-10">Task standards</h3>
${table(
  ['Task', 'What good looks like'],
  [
    ['Surface cleaning &amp; dust removal', 'Reachable surfaces free of visible dust, smudges and debris; items handled carefully and returned.'],
    ['Spot cleaning', 'Marks and spills addressed with a finish-appropriate product; no aggressive scrubbing on unknown surfaces.'],
    ['Vacuuming &amp; damp mopping', 'Traffic lanes, edges and corners addressed; standing water minimized; wet-floor warnings used.'],
    ['Restroom fixture cleaning', 'Fixtures and surrounding surfaces cleaned and disinfected with labeled products; mirrors and partitions addressed.'],
    ['Glass, mirrors &amp; high-touch', 'Streak-free accessible glass; handles, switches, rails and shared controls cleaned on schedule.'],
    ['Waste &amp; consumables', 'Receptacles emptied, liners replaced, waste centralized per site rule; consumables only where scoped.'],
  ],
  'table--compact',
)}

<div class="contact-band mt-10">
  <div>
    <div class="phone">${FACTS.phone}</div>
    <div class="line"><strong>${FACTS.email}</strong> &middot; ${FACTS.site}</div>
    <div class="line">${FACTS.hours}</div>
  </div>
  ${qrBlock('Scan to request a walkthrough')}
</div>
`,
  );

const leaveBehindPage3 = () =>
  page(
    'Commercial Leave-Behind',
    'Commercial outreach',
    `
${sectionLabel('Quality, qualifications &amp; onboarding')}
<h2 class="sm">A standard you can inspect</h2>
<div class="grid-2">
  <div>
    <p class="small">Our quality program uses a written scope, a site checklist and an inspection record. Each inspection is scored, exceptions are logged, corrections are assigned and the record is closed after reinspection. A safety, security or material scope failure is escalated &mdash; it is never averaged away.</p>
    <ul class="checks checks--tight small">
      <li>Walkthrough and documented expectations</li>
      <li>Site-specific scope and checklist</li>
      <li>Crew briefing before service</li>
      <li>Cleaner self-inspection</li>
      <li>Lead or supervisor verification</li>
      <li>Corrective action and closure</li>
    </ul>
    <p class="tiny muted mt-04">Program organized around management principles reflected in ISSA CIMS. Sparkling Standard does not claim ISSA or CIMS certification.</p>
  </div>
  <div class="card card--gold">
    <h3>Qualifications</h3>
    <table class="table table--plain table--compact">
      <tbody>
        <tr><td>Legal entity</td><td>${FACTS.legal}, Florida LLC</td></tr>
        <tr><td>General liability</td><td>${FACTS.gl}</td></tr>
        <tr><td>Workers&rsquo; comp</td><td>Active coverage</td></tr>
        <tr><td>Certificates</td><td>Available upon request</td></tr>
        <tr><td>Bond</td><td>Not currently represented</td></tr>
      </tbody>
    </table>
    <p class="tiny muted mt-04">Coverage is subject to the policy terms, conditions, exclusions and limits. A certificate is evidence of insurance, not a contract.</p>
  </div>
</div>

<h2 class="sm mt-12">How onboarding works</h2>
<div class="grid-2">
  <div>
    ${numberedList([
      'Initial inquiry and decision-maker conversation.',
      'Facility walkthrough and recorded conditions.',
      'Written proposal with scope, frequency and price.',
      'Scope review, acceptance and electronic agreement.',
      'Access, security and insurance confirmed.',
      'First service completed and inspected.',
    ])}
  </div>
  <div>
    ${numberedList([
      'Recurring schedule activated.',
      'Monthly invoice issued with Net 15 terms.',
      'Quality record and exceptions reviewed.',
      '30-day account review.',
      'Scope changes handled by written change order.',
      'Ongoing communication with your account contact.',
    ])}
  </div>
</div>

<div class="callout mt-10">
  <div class="label">What we will not do</div>
  <p class="small">We will not quote a commercial facility from a phone call, add work without written authorization, promise specialty work outside our capability, or represent the company as bonded or certified when it is not.</p>
</div>

<h3 class="mt-10">The first 30 days</h3>
<div class="grid-4" style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:0.1in;">
  <div class="card card--cream"><h4>First service</h4><p class="small mb-0">Crew briefed on the site scope; first service completed and inspected.</p></div>
  <div class="card card--cream"><h4>Exceptions</h4><p class="small mb-0">Any miss is recorded, corrected and reinspected.</p></div>
  <div class="card card--cream"><h4>Billing</h4><p class="small mb-0">First invoice delivered with Net 15 terms.</p></div>
  <div class="card card--cream"><h4>Review</h4><p class="small mb-0">30-day account review and scope check.</p></div>
</div>

<div class="callout mt-12">
  <div class="label">Service area</div>
  <p class="small">${FACTS.serviceArea}</p>
</div>

<p class="center" style="font-family:var(--font-display); font-style:italic; font-size:15pt; color:var(--rose-700); margin-top:0.16in;">&ldquo;${FACTS.slogan}&rdquo;</p>

<div class="contact-band mt-10">
  <div>
    <div class="phone">${FACTS.phone}</div>
    <div class="line"><strong>${FACTS.email}</strong> &middot; ${FACTS.site}</div>
    <div class="line">${FACTS.hours}</div>
  </div>
  ${qrBlock('Scan to request a walkthrough')}
</div>
`,
  );

const leaveBehindDoc = () => [leaveBehindPage1(), leaveBehindPage2(), leaveBehindPage3()];

// ---------------------------------------------------------------- Full package cover and contents

const coverPage = () =>
  page(
    'Commercial Vendor Package',
    'Customer-facing document',
    `
<div class="cover">
  <div>
    <div class="cover-top">
      <div>
        <div class="cover-kicker">Commercial vendor qualification package</div>
        <div class="cover-title">Commercial Cleaning.<br>Exceptional Standards.</div>
        <div class="cover-sub">${FACTS.slogan}</div>
        <div class="cover-rule"></div>
        <div class="cover-body">Prepared for property managers, business owners, church administrators and facility managers who need a dependable, accountable cleaning partner in the Pensacola area.</div>
      </div>
      <img class="cover-logo" src="${LOGO_URL}" alt="Sparkling Standard logo">
    </div>
    <div class="grid-2 mt-16">
      <div class="card card--cream">
        <h3>Inside this package</h3>
        <ol class="cover-list">
          <li><span>01</span><strong>Capability statement</strong><span>Who we are and how we work</span></li>
          <li><span>02</span><strong>Commercial scope of work</strong><span>Areas, tasks and frequency</span></li>
          <li><span>03</span><strong>Quality assurance</strong><span>Inspection, scoring and correction</span></li>
          <li><span>04</span><strong>Safety &amp; security</strong><span>Personnel, chemicals and access</span></li>
          <li><span>05</span><strong>Onboarding</strong><span>From walkthrough to recurring service</span></li>
          <li><span>06</span><strong>Insurance &amp; qualifications</strong><span>Vendor review information</span></li>
        </ol>
      </div>
      <div>
        <div class="card">
          <h3>Company</h3>
          <p class="small"><strong>${FACTS.brand}</strong><br>${FACTS.legal}<br>${FACTS.phone} &middot; ${FACTS.email}<br>${FACTS.site}</p>
          <p class="small muted">${FACTS.serviceArea}</p>
        </div>
        <div class="card card--gold mt-08">
          <h3>Request a walkthrough</h3>
          <div class="qr-block">
            <div class="qr-frame" style="width:0.82in;height:0.82in;"><img src="${QR_URL}" alt="QR code for the commercial walkthrough page"></div>
            <div class="qr-copy">
              <strong>Scan or visit</strong>
              <span>${FACTS.site}/commercial-cleaning</span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div class="grid-3 mt-16">
      <div class="card">
        <h4>Written scope</h4>
        <p class="small mb-0">The areas, tasks, frequency, price and exclusions are documented before the first visit.</p>
      </div>
      <div class="card">
        <h4>Documented quality</h4>
        <p class="small mb-0">Inspections are scored, exceptions are recorded and corrections are closed after reinspection.</p>
      </div>
      <div class="card">
        <h4>Owner accountability</h4>
        <p class="small mb-0">The founder remains the escalation point for the account, not a call center.</p>
      </div>
    </div>

    <div class="center mt-16">
      <p style="font-family:'Great Vibes', cursive; font-size:26pt; line-height:1; color:var(--rose-700); margin:0;">Standards That Sparkle.</p>
      <p class="small muted mt-06">A commercial cleaning partner built around clear scopes, inspected work and direct communication.</p>
    </div>
  </div>
  <div class="cover-meta">
    <div><strong>Version</strong>${VERSION} &middot; ${DOC_DATE}</div>
    <div><strong>Market</strong>Pensacola &amp; Cantonment, Florida</div>
    <div><strong>Use</strong>Commercial vendor review</div>
    <div><strong>Contact</strong>${FACTS.email}</div>
  </div>
</div>
`,
    { cover: true },
  );

const contentsPage = (sections) =>
  page(
    'Contents',
    'Customer-facing document',
    `
${sectionLabel('Contents')}
<h2 class="sm">Commercial Vendor Qualification Package</h2>
<p class="small muted">Each section is also available as a standalone document for vendor packets and facility files.</p>
<div class="mt-10">
  ${sections
    .map(
      (section) => `<div class="contents-row">
    <span class="num">${String(section.number).padStart(2, '0')}</span>
    <span class="title">${section.title}</span>
    <span class="desc">${section.desc}</span>
    <span class="dots"></span>
    <span class="pg">${section.page}</span>
  </div>`,
    )
    .join('')}
</div>
<div class="callout mt-12">
  <div class="label">How to use this package</div>
  <p class="small">Start with the capability statement for the shortest introduction. Use the scope and quality sections for the facility review. Use the insurance sheet for vendor onboarding. The documents are designed to be printed on US Letter paper or reviewed digitally.</p>
</div>
<div class="contact-band mt-12">
  <div>
    <div class="phone">${FACTS.phone}</div>
    <div class="line"><strong>${FACTS.email}</strong> &middot; ${FACTS.site}</div>
    <div class="line">${FACTS.hours}</div>
  </div>
  ${qrBlock('Scan to request a walkthrough')}
</div>
`,
  );

const fullPackageDoc = () => {
  const capability = capabilityDoc();
  const scope = scopeDoc();
  const qa = qaDoc();
  const safety = safetyDoc();
  const onboarding = onboardingDoc();
  const insurance = insuranceDoc();

  const coverCount = 2; // cover + contents
  const sections = [
    { number: 1, title: 'Capability statement', desc: 'Company, capabilities and qualifications', pages: capability.length },
    { number: 2, title: 'Commercial scope of work', desc: 'Areas, tasks, frequency and exclusions', pages: scope.length },
    { number: 3, title: 'Quality assurance & inspection', desc: 'Cycle, criteria, scoring and correction', pages: qa.length },
    { number: 4, title: 'Safety, security & personnel', desc: 'Chemicals, access, incidents and closeout', pages: safety.length },
    { number: 5, title: 'Commercial onboarding', desc: 'Walkthrough through recurring service', pages: onboarding.length },
    { number: 6, title: 'Insurance & vendor qualifications', desc: 'Owner-confirmed company and coverage information', pages: insurance.length },
  ];
  let nextPage = coverCount + 1;
  const withPages = sections.map((section) => {
    const entry = { ...section, page: nextPage };
    nextPage += section.pages;
    return entry;
  });
  const contents = contentsPage(withPages);
  return [coverPage(), contents, ...capability, ...scope, ...qa, ...safety, ...onboarding, ...insurance];
};

// ---------------------------------------------------------------- Internal owner field guide

const fieldGuidePage1 = () =>
  page(
    'Owner Field Guide',
    'Internal use',
    `
${sectionLabel('Commercial outreach field guide')}
<h1 class="xs">Tomorrow&rsquo;s Commercial Outreach</h1>
<p class="lead">A practical, honest approach for the first visit. The goal is a walkthrough and a written scope, not a pressured close.</p>
<div class="rule"></div>

<div class="grid-2">
  <div class="card card--gold">
    <h3>30-second introduction</h3>
    <p class="small">&ldquo;Hi, I&rsquo;m ${FACTS.founder} with ${FACTS.brand}. We&rsquo;re a local, owner-operated commercial cleaning company. I&rsquo;m stopping by to introduce myself and ask who handles facility cleaning here.&rdquo;</p>
    <p class="small">If the person is not the decision-maker: &ldquo;Who is the best person to speak with about the cleaning schedule and vendor requirements?&rdquo;</p>
  </div>
  <div class="card">
    <h3>Questions that qualify</h3>
    <ul class="checks checks--tight small">
      <li>Who owns the cleaning decision?</li>
      <li>What is cleaned now, and how often?</li>
      <li>When does the current agreement renew?</li>
      <li>What is not working with the current arrangement?</li>
      <li>What access, security or insurance rules apply?</li>
      <li>May I schedule a walkthrough?</li>
    </ul>
  </div>
</div>

<h2 class="sm mt-12">If they already have a cleaning contractor</h2>
<div class="grid-2">
  <div>
    <p class="small">Do not criticize the incumbent. Position Sparkling Standard as a qualified alternative or backup:</p>
    <ul class="checks checks--tight small">
      <li>&ldquo;I&rsquo;m not asking you to change anything today. Many facilities keep a qualified backup for turnover, special projects or coverage when the primary vendor is unavailable.&rdquo;</li>
      <li>&ldquo;Would it be useful to have a written scope and price on file for your next renewal?&rdquo;</li>
      <li>&ldquo;When does your agreement renew? I can send a proposal 60&ndash;90 days before that date.&rdquo;</li>
    </ul>
  </div>
  <div class="callout">
    <div class="label">Walkthrough offer</div>
    <p class="small">&ldquo;Would a 20-minute walkthrough be useful? I&rsquo;ll look at the space, take notes and send a written scope with a clear price. No obligation.&rdquo;</p>
    <p class="tiny muted mt-04">Do not promise a free walkthrough, a discount or a response time that has not been approved.</p>
  </div>
</div>

<h2 class="sm mt-12">Collect the right information</h2>
${table(
  ['Field', 'Why it matters'],
  [
    ['Legal business name and DBA', 'The agreement and vendor file need the correct entity.'],
    ['Decision-maker name, title, email, phone', 'The proposal and signature go to the right person.'],
    ['Facility address, suite and square footage', 'The scope and price depend on the actual space.'],
    ['Restroom/fixture count and flooring', 'These drive labor and supplies.'],
    ['Current frequency and renewal date', 'Timing determines the follow-up and proposal deadline.'],
    ['Access, alarm and restricted areas', 'Security requirements must be documented before service.'],
    ['Insurance / vendor requirements', 'Certificates and additional-insured wording must be prepared.'],
    ['Source and follow-up date', 'Keeps the pipeline honest and prevents duplicate outreach.'],
  ],
  'table--compact',
)}

<h2 class="sm mt-12">Enter the prospect into the CRM</h2>
<ol class="steps">
  <li>Open <strong>Admin &rarr; Customers</strong> (or <strong>Admin &rarr; Leads &amp; Inquiries</strong>) and create the business customer with the legal name, primary contact and facility address.</li>
  <li>Record the source as commercial outreach and add a note with the walkthrough date, decision-maker and current vendor.</li>
  <li>After the walkthrough, open <strong>Admin &rarr; Commercial Accounts</strong> and create the facility/proposal from the customer file.</li>
  <li>Record the walkthrough in the facility record so the scope, access notes and contacts stay together.</li>
  <li>Do not create a second spreadsheet or a duplicate customer record for the same business.</li>
</ol>
`,
  );

const fieldGuidePage2 = () =>
  page(
    'Owner Field Guide',
    'Internal use',
    `
<h2 class="sm">Follow-up cadence</h2>
${table(
  ['When', 'Action', 'Goal'],
  [
    ['Day 0', 'Leave the capability statement or three-page leave-behind; record the contact and next step.', 'Be remembered and get the right contact.'],
    ['Day 2', 'One short email or call referencing the visit.', 'Confirm the walkthrough or answer questions.'],
    ['Day 5', 'One polite follow-up if there has been no response.', 'Keep the conversation moving without pressure.'],
    ['Day 14', 'Second follow-up with a specific walkthrough time option.', 'Make it easy to say yes.'],
    ['Quarterly', 'Check in before the next renewal cycle.', 'Stay present without pestering.'],
  ],
  'table--compact',
)}

<h2 class="sm mt-12">Proposal and onboarding sequence</h2>
<div class="grid-2">
  <div>
    ${numberedList([
      'Complete the walkthrough form and record the facility facts.',
      'Confirm the customer and facility in Admin.',
      'Create the commercial proposal with areas, tasks and frequency.',
      'Publish the proposal, then send it for electronic signature.',
      'Confirm the signed agreement and create the contract.',
      'Approve the recurring schedule and assign the crew.',
    ])}
  </div>
  <div>
    ${numberedList([
      'Confirm access instructions and key/fob custody.',
      'Deliver the insurance certificate the client requires.',
      'Brief the crew on the site-specific scope.',
      'Complete and inspect the first service.',
      'Generate the first invoice and confirm delivery.',
      'Schedule the 30-day account review.',
    ])}
  </div>
</div>

<h2 class="sm mt-12">What to bring tomorrow</h2>
<div class="grid-3">
  <div class="card">
    <h3>Print</h3>
    <ul class="checks checks--tight small">
      <li>Three-page leave-behind</li>
      <li>Capability statement</li>
      <li>Walkthrough forms</li>
      <li>Business cards</li>
      <li>Pen and clipboard</li>
    </ul>
  </div>
  <div class="card">
    <h3>Tools</h3>
    <ul class="checks checks--tight small">
      <li>Phone with camera</li>
      <li>Tape measure or laser</li>
      <li>Notes on the target business</li>
      <li>Route and parking plan</li>
      <li>This field guide</li>
    </ul>
  </div>
  <div class="card">
    <h3>Do not</h3>
    <ul class="checks checks--tight small">
      <li>Quote from the car</li>
      <li>Promise a price without a scope</li>
      <li>Claim bonded or certified status</li>
      <li>Offer unapproved discounts</li>
      <li>Criticize the current cleaner</li>
    </ul>
  </div>
</div>

<h2 class="sm mt-12">Common objections, honest responses</h2>
${table(
  ['Objection', 'Response'],
  [
    ['We already have a cleaner.', 'That is reasonable. Many facilities keep a qualified backup for turnover, projects or coverage. May I send a written scope for your next renewal?'],
    ['We need the cheapest price.', 'We are not the lowest bidder. We quote the actual scope and frequency so the price holds up. If the budget is fixed, tell us and we will show what fits.'],
    ['Can you start tomorrow?', 'We can often schedule a walkthrough quickly. Service begins after the scope, agreement and access are confirmed, so the first visit is set up correctly.'],
    ['Do you have references?', 'We do not publish invented references. We can discuss relevant experience and the written quality process, and we will not manufacture a testimonial.'],
    ['Are you bonded?', 'We do not represent ourselves as bonded. We carry general liability and workers&rsquo; compensation; certificates are available. Tell us if your vendor program requires a bond.'],
    ['Can you handle medical waste?', 'No. We clean ordinary medical-office common areas only. Clinical, regulated infection-control and medical-waste work is outside our scope.'],
  ],
  'table--compact',
)}

<div class="grid-2 mt-10">
  <div class="callout callout--rose">
    <div class="label">Qualification red flags</div>
    <p class="small">No decision-maker identified &middot; refuses a walkthrough &middot; demands a price without a scope &middot; requires a specialty we do not hold &middot; asks us to skip insurance or access documentation &middot; current contract is in active dispute.</p>
  </div>
  <div class="callout">
    <div class="label">The standard for every visit</div>
    <p class="small">Be brief, be honest and make the next step easy. The objective is not to win the conversation. It is to become the easiest qualified cleaning company to engage.</p>
  </div>
</div>
`,
  );

const fieldGuideDoc = () => [fieldGuidePage1(), fieldGuidePage2()];

// ---------------------------------------------------------------- Industry standards reference register

const registerPage1 = () =>
  page(
    'Industry Standards Register',
    'Internal reference',
    `
${sectionLabel('Internal reference register')}
<h1 class="xs">Industry Standards &amp; Implementation Register</h1>
<p class="lead">The research basis for the commercial quality, safety and onboarding materials. This is an internal reference, not a certification claim.</p>
<div class="rule"></div>

<h2 class="sm">Primary sources used</h2>
${table(
  ['Source', 'Reference', 'What it informed'],
  [
    ['ISSA CIMS overview', 'cims.issa.com/cims-standard-overview/', 'Management-system structure: customer requirements, service delivery, human resources, health and safety, environmental stewardship, management accountability.'],
    ['ISSA CIMS standard materials', 'cims.issa.com/cims-standard-download/', 'Quality-cycle language: scope, execution, inspection, corrective action, management review.'],
    ['CDC facility cleaning guidance', 'cdc.gov/hygiene/about/when-and-how-to-clean-and-disinfect-a-facility.html', 'Routine cleaning versus targeted disinfection; clean-first principle; follow product label.'],
    ['OSHA cleaning chemicals', 'osha.gov/publications/bytopic/cleaning-chemicals', 'Chemical hazard awareness, labeling, SDS and safe use.'],
    ['OSHA Hazard Communication', '29 CFR 1910.1200', 'Labels, safety data sheets, employee information and training.'],
    ['OSHA PPE', '29 CFR 1910.132', 'Hazard assessment and appropriate personal protective equipment.'],
    ['NIOSH worker protection', 'cdc.gov/niosh/docs/2012-126/', 'Worker protection and safe cleaning practices.'],
    ['EPA disinfectant labels', 'EPA FIFRA labeling requirements', 'Use only according to the registered label; no off-label claims.'],
  ],
  'table--compact',
)}

<h2 class="sm mt-12">Principles translated into Sparkling Standard practice</h2>
${table(
  ['Principle', 'Company practice', 'Where it appears'],
  [
    ['Customer requirements', 'Walkthrough, written scope, client-specific rules and change orders.', 'Scope, onboarding, proposal'],
    ['Service delivery', 'Site checklist, crew briefing, consistent execution and closeout.', 'Quality program, safety checklist'],
    ['Human resources', 'Onboarding, site orientation, task briefing and training records.', 'Safety, internal checklist'],
    ['Health and safety', 'Chemical labeling, SDS, PPE, wet-floor controls, incident reporting.', 'Safety standards, internal checklist'],
    ['Environmental stewardship', 'Label-compliant products, measured dilution, waste and recycling rules.', 'Scope, safety'],
    ['Management accountability', 'Owner review of inspections, exceptions and account performance.', 'Quality program'],
  ],
  'table--compact',
)}

<div class="grid-2 mt-12">
  <div class="card card--cream">
    <h3>How this register is maintained</h3>
    <p class="small">Review the source links and the company&rsquo;s practices at least annually or before a major commercial account. Update the register when a product, procedure, certificate or service scope changes. Do not treat a source link as proof of company certification.</p>
  </div>
  <div class="card card--cream">
    <h3>Source verification rule</h3>
    <p class="small">A primary source informs a practice; it does not certify the company. Keep the actual training record, SDS, certificate or inspection evidence with the practice. If the evidence does not exist, mark the practice as proposed or owner-verify, not implemented.</p>
  </div>
</div>
`,
  );

const registerPage2 = () =>
  page(
    'Industry Standards Register',
    'Internal reference',
    `
<h2 class="sm">Implementation status</h2>
${table(
  ['Practice', 'Status', 'Evidence or next action'],
  [
    ['Written commercial scope and proposal', '<span class="pill pill--rose">Implemented</span>', 'Commercial proposal editor, server totals, publish/send and signed agreement.'],
    ['Electronic signature and executed copy', '<span class="pill pill--rose">Implemented</span>', 'Existing signing system; commercial proposal bundle.'],
    ['Commercial contract billing', '<span class="pill pill--rose">Implemented</span>', 'Accepted proposal to contract; idempotent period invoices.'],
    ['Recurring commercial scheduling', '<span class="pill pill--rose">Implemented</span>', 'Contract schedule preview/approval; recurring plan and appointments.'],
    ['Quality inspection form', '<span class="pill pill--gold">Documented</span>', 'Inspection and corrective-action PDFs created; use them on the first commercial account.'],
    ['Quality software module', '<span class="pill pill--cream">Not built</span>', 'Do not claim an inspection portal. Propose separately if volume requires it.'],
    ['SDS file and chemical inventory', '<span class="pill pill--gold">Owner verify</span>', 'Confirm current SDS folder and product list before the first commercial service.'],
    ['PPE and equipment stock', '<span class="pill pill--gold">Owner verify</span>', 'Confirm gloves, eye protection, wet-floor signs and equipment condition.'],
    ['Employee training records', '<span class="pill pill--gold">Owner verify</span>', 'Confirm onboarding and site briefing records in the employee system.'],
    ['Access/key custody log', '<span class="pill pill--gold">Owner verify</span>', 'Use the commercial key custody authorization when keys/fobs are held.'],
    ['Insurance certificates', '<span class="pill pill--gold">Owner action</span>', 'Locate the actual COI/workers&rsquo; comp certificates; verify carrier, policy dates and classifications.'],
    ['Janitorial bond', '<span class="pill pill--cream">Not obtained</span>', 'Do not claim bonded status. Confirm coverage and amount before any claim.'],
  ],
  'table--compact',
)}

<h2 class="sm mt-12">What we do not claim</h2>
<div class="grid-2">
  <div class="callout callout--rose">
    <div class="label">No certification claim</div>
    <p class="small">Sparkling Standard does not claim ISSA certification, CIMS certification, CIMS-GB certification, OSHA certification of the company, hospital-grade service, guaranteed pathogen elimination or regulatory compliance beyond what has been established.</p>
  </div>
  <div class="callout">
    <div class="label">Policy is not proof</div>
    <p class="small">A written policy is not the same as completed employee training, an actual certificate or an independent audit. Keep the training record, certificate or inspection evidence with the policy.</p>
  </div>
</div>

<h2 class="sm mt-12">Owner decisions before the first commercial account</h2>
<ol class="steps">
  <li>Approve the proposed response targets: one-business-day acknowledgement, correction by the next scheduled service, immediate escalation for safety/security.</li>
  <li>Set the inspection frequency for each account (for example, every visit for the first 30 days, then weekly or monthly).</li>
  <li>Confirm the product list and SDS folder; remove any product without a current SDS.</li>
  <li>Confirm PPE, equipment and wet-floor supplies are available before the first job.</li>
  <li>Locate the actual general liability and workers&rsquo; compensation certificates; record carrier, policy number, effective dates and classifications privately.</li>
  <li>Do not claim a bond until the owner confirms an effective bond and its coverage amount.</li>
</ol>

<h3 class="mt-08">Implementation evidence checklist</h3>
${table(
  ['Practice', 'Evidence to keep', 'Location', 'Verified'],
  [
    ['Written scope', 'Signed commercial agreement and proposal snapshot', 'Client file', ''],
    ['Electronic signature', 'Executed copy, signer, timestamp and content hash', 'Signing record', ''],
    ['Contract billing', 'Contract record and period invoices', 'Finance', ''],
    ['Recurring scheduling', 'Approved schedule, recurring plan and appointments', 'Commercial Accounts', ''],
    ['Quality inspection', 'Scored inspection, exception log and closure', 'Client file', ''],
    ['Chemical safety', 'Current SDS, product list and training record', 'Operations', ''],
  ],
  'table--compact table--form',
)}
`,
  );

const registerDoc = () => [registerPage1(), registerPage2()];

// ---------------------------------------------------------------- Private vendor document checklist

const privateChecklistPage = () =>
  page(
    'Private Vendor Checklist',
    'Confidential - owner use',
    `
${sectionLabel('Private vendor document collection')}
<h1 class="xs">Vendor Qualification Document Checklist</h1>
<p class="lead">For qualified recipients only. Keep this collection outside the website repository and outside any publicly served folder.</p>
<div class="rule"></div>

<div class="callout callout--rose">
  <div class="label">Security rule</div>
  <p class="small">Never publish EIN information, W-9s, insurance account credentials, policy numbers, private owner details or confidential financial records on the public website or in publicly served repository assets. Share documents only with a verified client contact through a secure channel.</p>
</div>

<h2 class="sm mt-10">Document register</h2>
${table(
  ['Document', 'Status', 'Private location', 'Renewal / notes'],
  [
    ['Commercial general liability certificate', '<span class="pill pill--gold">Owner to attach</span>', '[Carrier] &middot; [Policy number] &middot; [Effective date]', 'Verify $1M / $2M limits and classification.'],
    ['Workers&rsquo; compensation certificate', '<span class="pill pill--gold">Owner to attach</span>', '[Carrier] &middot; [Policy number] &middot; [Effective date]', 'Verify active coverage and classification.'],
    ['Janitorial bond certificate', '<span class="pill pill--cream">Not obtained</span>', 'Do not create a placeholder certificate.', 'Do not claim bonded status until effective.'],
    ['W-9', '<span class="pill pill--gold">Owner to attach</span>', 'Private tax folder', 'Release directly to the client; do not publish.'],
    ['Florida Articles of Organization', '<span class="pill pill--rose">Located</span>', 'Private legal folder', 'Attach a copy for vendor onboarding.'],
    ['Additional insured endorsement', '<span class="pill pill--gold">Per client</span>', '[Carrier] &middot; [Client legal name]', 'Request only when required and carrier-approved.'],
    ['Business license / local registration', '<span class="pill pill--cream">Verify</span>', 'Private legal folder', 'Do not claim a license until confirmed.'],
    ['Safety data sheets', '<span class="pill pill--gold">Maintain</span>', 'Private operations folder', 'Current SDS for every product used.'],
    ['Employee training records', '<span class="pill pill--gold">Maintain</span>', 'Private employee folder', 'Onboarding, chemical, PPE and site briefing.'],
    ['Client vendor packet', '<span class="pill pill--gold">Per client</span>', 'Private client folder', 'Complete the client&rsquo;s exact form.'],
  ],
  'table--compact',
)}

<h2 class="sm mt-12">Private filename convention</h2>
<p class="small">Use a consistent, non-public naming pattern: <strong>SS-VENDOR-[document]-[year]-[client-or-renewal]</strong>. Store the current certificate and the prior certificate separately. Never overwrite an executed document.</p>

<h2 class="sm mt-12">Release checklist</h2>
<div class="grid-2">
  <div class="card">
    <h3>Before sending</h3>
    <ul class="checks checks--tight small">
      <li>Confirm the client&rsquo;s legal entity and certificate-holder wording.</li>
      <li>Confirm the required coverage and additional-insured wording.</li>
      <li>Use the current certificate; check effective and expiration dates.</li>
      <li>Redact EIN or account numbers unless the client requires them.</li>
      <li>Send through a secure channel, not a public link.</li>
    </ul>
  </div>
  <div class="card card--gold">
    <h3>After sending</h3>
    <ul class="checks checks--tight small">
      <li>Record what was sent, to whom and when.</li>
      <li>Save the client&rsquo;s acknowledgement.</li>
      <li>Calendar the certificate renewal date.</li>
      <li>Replace expired certificates before the next request.</li>
      <li>Never send a certificate that has not been verified.</li>
    </ul>
  </div>
</div>

<div class="callout mt-10">
  <div class="label">Placeholder rule</div>
  <p class="small">Placeholders such as [Carrier], [Policy number], [Effective date], [Expiration date], [Coverage limits] and [Certificate holder] belong only in this private preparation checklist. Never place them in a finalized customer-facing marketing PDF.</p>
</div>
`,
  );

const privateChecklistDoc = () => [privateChecklistPage()];

// ---------------------------------------------------------------- Build

function ensureDirectories() {
  for (const directory of [P0_DIR, DOCS_DIR, INTERNAL_DIR, SOURCES_DIR, PROOFS_DIR, PRIVATE_DIR, RENDER_DIR]) {
    fs.mkdirSync(directory, { recursive: true });
  }
}

function writeSource(name, pages) {
  const html = htmlDocument(name, pages);
  const file = path.join(SOURCES_DIR, `${name}.html`);
  fs.writeFileSync(file, html, 'utf8');
  return file;
}

async function renderPdf(browser, name, pages, outputDir, proofFolder) {
  const html = htmlDocument(name, pages);
  const htmlFile = path.join(RENDER_DIR, `${name}.html`);
  fs.writeFileSync(htmlFile, html, 'utf8');
  const context = await browser.newContext({
    viewport: { width: 816, height: 1056 },
    deviceScaleFactor: 1.5,
  });
  const renderPage = await context.newPage();
  await renderPage.goto(pathToFileURL(htmlFile).href, { waitUntil: 'load' });
  await renderPage.evaluate(() => document.fonts.ready);
  await renderPage.waitForFunction(() =>
    Array.from(document.images).every((image) => image.complete && image.naturalWidth > 0),
  );

  const overflows = await renderPage.$$eval('.content', (elements) =>
    elements.map((element, index) => ({
      page: index + 1,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      delta: element.scrollHeight - element.clientHeight,
    })),
  );
  const clipped = overflows.filter((entry) => entry.delta > 1);
  if (clipped.length > 0) {
    throw new Error(
      `Page overflow in ${name}: ${clipped
        .map((entry) => `page ${entry.page} (${entry.delta}px)`)
        .join(', ')}. Reduce content or spacing before printing.`,
    );
  }

  const pdfPath = path.join(outputDir, `${name}.pdf`);
  await renderPage.pdf({
    path: pdfPath,
    printBackground: true,
    preferCSSPageSize: true,
  });

  const proofDir = path.join(PROOFS_DIR, proofFolder);
  fs.mkdirSync(proofDir, { recursive: true });
  const sheets = await renderPage.$$('.sheet');
  for (let index = 0; index < sheets.length; index += 1) {
    await sheets[index].screenshot({
      path: path.join(proofDir, `page-${String(index + 1).padStart(2, '0')}.png`),
      animations: 'disabled',
    });
  }
  await context.close();
  return { pdfPath, pages: pages.length, proofDir };
}

async function main() {
  ensureDirectories();
  const browser = await chromium.launch({ headless: true });
  const results = [];
  try {
    const groups = [
      { name: 'Sparkling-Standard-Commercial-Capability-Statement', pages: capabilityDoc(), dir: DOCS_DIR, proof: 'capability' },
      { name: 'Sparkling-Standard-Commercial-Scope-of-Work', pages: scopeDoc(), dir: DOCS_DIR, proof: 'scope' },
      { name: 'Sparkling-Standard-Quality-Assurance-and-Inspection-Program', pages: qaDoc(), dir: DOCS_DIR, proof: 'quality' },
      { name: 'Sparkling-Standard-Safety-Security-and-Personnel-Standards', pages: safetyDoc(), dir: DOCS_DIR, proof: 'safety' },
      { name: 'Sparkling-Standard-Commercial-Onboarding-Overview', pages: onboardingDoc(), dir: DOCS_DIR, proof: 'onboarding' },
      { name: 'Sparkling-Standard-Insurance-and-Vendor-Qualifications', pages: insuranceDoc(), dir: DOCS_DIR, proof: 'insurance' },
      { name: 'Sparkling-Standard-Commercial-Walkthrough-Form', pages: walkthroughDoc(), dir: P0_DIR, proof: 'walkthrough-form' },
      { name: 'Sparkling-Standard-Quality-Inspection-and-Corrective-Action-Form', pages: inspectionDoc(), dir: INTERNAL_DIR, proof: 'inspection-form' },
      { name: 'Sparkling-Standard-Commercial-Leave-Behind', pages: leaveBehindDoc(), dir: P0_DIR, proof: 'leave-behind' },
      { name: 'Sparkling-Standard-Commercial-Vendor-Qualification-Package', pages: fullPackageDoc(), dir: DOCS_DIR, proof: 'full-package' },
      { name: 'Sparkling-Standard-Commercial-Internal-Safety-Checklist', pages: [safetyInternalPage()], dir: INTERNAL_DIR, proof: 'safety-internal' },
      { name: 'Sparkling-Standard-Commercial-Owner-Field-Guide', pages: fieldGuideDoc(), dir: INTERNAL_DIR, proof: 'field-guide' },
      { name: 'Sparkling-Standard-Industry-Standards-Reference-Register', pages: registerDoc(), dir: INTERNAL_DIR, proof: 'standards-register' },
      { name: 'Sparkling-Standard-Private-Vendor-Document-Checklist', pages: privateChecklistDoc(), dir: PRIVATE_DIR, proof: 'private-vendor-checklist' },
    ];

    for (const group of groups) {
      writeSource(group.name, group.pages);
      const result = await renderPdf(browser, group.name, group.pages, group.dir, group.proof);
      results.push({ name: group.name, ...result });
      console.log(`built ${group.name}.pdf (${result.pages} page${result.pages === 1 ? '' : 's'})`);
    }
  } finally {
    await browser.close();
  }

  const summary = results.map((result) => ({
    file: result.pdfPath,
    pages: result.pages,
    proofs: result.proofDir,
  }));
  fs.writeFileSync(
    path.join(OUT_DIR, 'BUILD-MANIFEST.json'),
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        version: VERSION,
        documentDate: DOC_DATE,
        qrDestination: FACTS.qrDestination,
        outputs: summary,
      },
      null,
      2,
    ),
    'utf8',
  );
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
