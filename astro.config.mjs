import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Site configuration.
//
// The production domain is owner-confirmed (October 2026). PUBLIC_SITE_URL
// overrides it in build environments (Cloudflare Pages); the default below
// keeps canonical URLs, the sitemap and generated marketing assets correct
// without environment setup. Preview deployments must set
// PUBLIC_PREVIEW_MODE=true so nothing is indexed. See docs/DEPLOYMENT.md and
// docs/launch/OWNER-INPUT-REQUIRED.md.
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const site = process.env.PUBLIC_SITE_URL || 'https://sparkling-standard.com';

export default defineConfig({
  site,
  output: 'static',
  trailingSlash: 'always',
  vite: {
    build: {
      // Keep every executable script as an external bundled file so the
      // production CSP can drop 'unsafe-inline' from script-src.
      assetsInlineLimit: 0,
    },
  },
  integrations: [
    sitemap({
      filter: (page) =>
        !page.includes('/404') &&
        !page.includes('/thank-you') &&
        !page.includes('/estimate/payment-success') &&
        !page.includes('/estimate/payment-canceled') &&
        !page.includes('/estimate/payment-resume') &&
        !page.includes('/leave-review') &&
        !page.includes('/gift-admin') &&
        !page.includes('/invoice-payment') &&
        !page.includes('/invoice-pay') &&
        !page.includes('/payment-authorization') &&
        !page.includes('/admin') &&
        !page.includes('/employee') &&
        !page.includes('/document-sign') &&
        !page.includes('/demo') &&
        !page.includes('/portal') &&
        !page.includes('/gift-certificates/success') &&
        !page.includes('/gift-certificates/redeem') &&
        !page.includes('/locations/tampa-bay'),
    }),
  ],
});
