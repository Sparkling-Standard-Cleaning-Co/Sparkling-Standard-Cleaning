// Browser tests — desktop header alignment/about navigation and the About
// page's founder + heritage story. Run with: npm run test:browser on :4403.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const PORT = 4403;
const BASE = `http://localhost:${PORT}`;

let server;
let browser;

before(async () => {
  server = spawn(process.execPath, ['tests/browser/preview-server.mjs', 'preview', '--port', String(PORT)], {
    stdio: 'ignore',
    windowsHide: true,
  });
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(BASE + '/', { signal: AbortSignal.timeout(1500) });
      if (response.ok) {
        browser = await chromium.launch();
        return;
      }
    } catch {
      // not ready yet
    }
    await delay(500);
  }
  throw new Error('preview server did not become ready on ' + BASE);
});

after(async () => {
  await browser?.close();
  server?.kill();
});

async function open(path, width, height = 900) {
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  await page.goto(BASE + path, { waitUntil: 'load' });
  return { context, page };
}

const centerY = (box) => box.y + box.height / 2;

for (const width of [1024, 1280, 1440, 1680]) {
  test(`desktop header fits and aligns at ${width}px`, async () => {
    const { context, page } = await open('/', width);
    try {
      // Cleaning types, Service Area, FAQ and About are the primary desktop items.
      const about = page.locator('.site-nav__links a[href="/about/"]');
      assert.equal(await about.isVisible(), true, 'About link visible in desktop nav');
      assert.equal((await about.textContent())?.trim(), 'About');
      const serviceArea = page.locator('.site-nav__links a[href="/service-area/"]');
      assert.equal(await serviceArea.isVisible(), true, 'Service Area link visible in desktop nav');
      const faq = page.locator('.site-nav__links a[href="/faq/"]');
      assert.equal(await faq.isVisible(), true, 'FAQ link visible in desktop nav');
      const types = page.locator('.site-nav__links .nav-dropdown__trigger');
      assert.equal(await types.isVisible(), true, 'Types of Cleanings dropdown visible');
      assert.match((await types.textContent())?.trim() ?? '', /^Types of Cleanings/);

      // Every label shares one vertical centerline and a single-line height.
      const boxes = await page.locator('.site-nav__links > li').evaluateAll((items) =>
        items.map((item) => {
          const rect = item.getBoundingClientRect();
          return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
        }),
      );
      assert.equal(boxes.length, 4, 'four primary navigation items');
      const centers = boxes.map(centerY);
      const firstCenter = centers[0];
      for (const center of centers) {
        assert.ok(Math.abs(center - firstCenter) <= 1, `labels share the centerline (${center} vs ${firstCenter})`);
      }
      const firstHeight = boxes[0].height;
      for (const box of boxes) {
        assert.ok(Math.abs(box.height - firstHeight) <= 1, 'all labels have the same height (no wrapping)');
      }

      // No overlap between logo, nav, phone button and the estimate CTA.
      const headerBox = await page.locator('.site-header__inner').boundingBox();
      const brandBox = await page.locator('.site-header .brand').boundingBox();
      const phoneButton = page.locator('.site-nav .btn--ghost');
      const ctaButton = page.locator('.site-nav .btn--primary');
      const phoneBox = (await phoneButton.count()) > 0 && (await phoneButton.isVisible())
        ? await phoneButton.boundingBox()
        : null;
      const ctaBox = await ctaButton.boundingBox();
      const navBox = await page.locator('.site-nav__links').boundingBox();
      assert.ok(headerBox && brandBox && ctaBox && navBox);
      assert.ok(brandBox.x + brandBox.width <= navBox.x + 1, 'logo does not overlap the nav');
      if (phoneBox) {
        assert.ok(navBox.x + navBox.width <= phoneBox.x + 1, 'nav does not overlap the phone button');
        assert.ok(phoneBox.x + phoneBox.width <= ctaBox.x + 1, 'phone does not overlap the estimate CTA');
      } else {
        assert.ok(navBox.x + navBox.width <= ctaBox.x + 1, 'nav does not overlap the estimate CTA');
      }
      assert.ok(ctaBox.x + ctaBox.width <= headerBox.x + headerBox.width + 1, 'CTA stays inside the header');

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      assert.ok(overflow <= 1, `no horizontal overflow at ${width}px`);
    } finally {
      await context.close();
    }
  });
}

test('the circular brand mark carries the full identity and links home', async () => {
  const { context, page } = await open('/', 1280, 900);
  try {
    const brand = page.locator('.site-header .brand');
    assert.equal(await brand.getAttribute('href'), '/');
    const logo = brand.locator('.brand__logo svg');
    assert.equal(await logo.count(), 1, 'circular logo present');
    const logoText = (await logo.textContent()) ?? '';
    assert.match(logoText, /Sparkling/, 'script word present');
    assert.match(logoText, /STANDARD/, 'STANDARD present');
    assert.match((await brand.getAttribute('aria-label')) ?? '', /Sparkling Standard/);
    assert.match((await brand.getAttribute('aria-label')) ?? '', /home/i);
    assert.equal(await brand.locator('.brand__descriptor').count(), 0, 'Cleaning Co. removed from the visual logo');
    assert.equal(await brand.locator('.brand__tagline').count(), 0, 'tagline removed from the visual logo');
  } finally {
    await context.close();
  }
});

test('Types of Cleanings exposes the seven approved cleaning categories', async () => {
  const { context, page } = await open('/', 1280, 900);
  try {
    await page.locator('.nav-dropdown__trigger').click();
    const links = page.locator('.nav-dropdown__menu a');
    assert.equal(await links.count(), 7, 'seven cleaning categories');
    const labels = await links.allTextContents();
    assert.deepEqual(
      labels.map((label) => label.trim()),
      [
        'Recurring Residential Cleaning',
        'Deep Cleaning',
        'Move-in and Move-out Cleaning',
        'Community Support Cleaning',
        'Short-term Rental Turnover Cleaning',
        'Commercial Cleaning',
        'Church Cleaning',
      ],
    );
    // House Cleaning must never appear as a bookable category (owner decision).
    assert.ok(
      labels.every((label) => label.trim() !== 'House Cleaning'),
      'House Cleaning is not a standalone offering',
    );
  } finally {
    await context.close();
  }
});

test('the compact mobile brand stays readable without descriptor or tagline', async () => {
  const { context, page } = await open('/', 390, 844);
  try {
    assert.equal(await page.locator('.site-header .brand__logo').isVisible(), true, 'circular logo visible');
    assert.equal(await page.locator('.site-header .brand__descriptor').count(), 0, 'Cleaning Co. is not in the mark');
    assert.equal(await page.locator('.site-header .brand__tagline').count(), 0, 'tagline is not in the mark');
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    assert.ok(overflow <= 1, `no horizontal overflow on mobile (${overflow})`);
  } finally {
    await context.close();
  }
});

test('the mobile menu exposes Service Area and FAQ alongside the cleaning services', async () => {
  const { context, page } = await open('/', 390, 844);
  try {
    const toggle = page.locator('[data-nav-toggle]');
    assert.equal(await toggle.isVisible(), true, 'menu button visible');
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('[data-nav-panel]').getAttribute('data-open'), 'true');
    const serviceArea = page.locator('#mobile-nav > .mobile-nav__links a[href="/service-area/"]');
    const faq = page.locator('#mobile-nav > .mobile-nav__links a[href="/faq/"]');
    assert.equal(await serviceArea.isVisible(), true, 'Service Area visible in the open mobile menu');
    assert.equal(await faq.isVisible(), true, 'FAQ visible in the open mobile menu');
    assert.equal((await serviceArea.textContent())?.trim(), 'Service Area');
    assert.equal((await faq.textContent())?.trim(), 'FAQ');
    assert.equal(await page.locator('#mobile-nav a[href="/recurring-cleaning/"]').count(), 1, 'cleaning services remain first');
  } finally {
    await context.close();
  }
});

test('the About page keeps the founder story and adds the heritage section', async () => {
  const { context, page } = await open('/about/', 1280, 900);
  try {
    // Founder story is preserved.
    const story = page.locator('#story');
    assert.equal(await story.count(), 1, 'founder story section present');
    const storyText = (await story.textContent()) ?? '';
    assert.match(storyText, /grandmother/i, 'grandmother story preserved');

    // Heritage section supports the story without replacing it.
    const heritage = page.locator('#heritage');
    assert.equal(await heritage.count(), 1, 'heritage section present');
    await heritage.scrollIntoViewIfNeeded();
    const heritageText = (await heritage.textContent()) ?? '';
    assert.match(heritageText, /Traditions worth carrying forward/);
    assert.match(heritageText, /proudly American/i);
    assert.match(heritageText, /European family heritage/i);
    assert.match(heritageText, /hard work, faith, family, responsibility and pride in craftsmanship/i);
    assert.match(heritageText, /dignity and respect/i);
    // No invented countries or immigration specifics.
    assert.doesNotMatch(heritageText, /England|Germany|Ireland|Italy|Poland|immigrat/i);

    // The owner-directed About simplification (2026-10-23): no hero estimate
    // CTA — the closing band remains the page's one estimate action.
    assert.equal(await page.locator('[data-cta="about-estimate"]').count(), 0, 'hero estimate CTA removed');
    assert.ok(await page.locator('a[href="/estimate/"]').count() >= 1, 'closing estimate CTA remains');
  } finally {
    await context.close();
  }
});

test('the About page presents Hayli’s official founder portrait with identification', async () => {
  const { context, page } = await open('/about/', 1280, 900);
  try {
    const portrait = page.locator('.founder-card img');
    assert.equal(await portrait.count(), 1, 'exactly one founder portrait');
    await portrait.scrollIntoViewIfNeeded();
    const loaded = await portrait.evaluate((image) => ({
      complete: image.complete,
      naturalWidth: image.naturalWidth,
      naturalHeight: image.naturalHeight,
      alt: image.getAttribute('alt') ?? '',
      src: image.getAttribute('src') ?? '',
    }));
    assert.ok(loaded.complete && loaded.naturalWidth > 0, 'portrait loads');
    assert.match(loaded.alt, /Hayli/, 'alt names the founder');
    assert.match(loaded.alt, /founder and owner-operator/i, 'alt states the role');
    assert.match(loaded.src, /hayli-founder/, 'the owner-supplied portrait asset is used');
    // Natural portrait proportions (≈0.86), never cropped to a stock ratio.
    const ratio = loaded.naturalWidth / loaded.naturalHeight;
    assert.ok(ratio > 0.8 && ratio < 0.95, `natural portrait ratio preserved (${ratio.toFixed(3)})`);

    // Visible identification beside the portrait (owner wording, 2026-10-23).
    assert.equal((await page.locator('.founder-card__name').textContent())?.trim(), 'Hayli');
    assert.equal(
      (await page.locator('.founder-card__role').textContent())?.trim(),
      'Founder / Owner-Operator',
    );

    // The owner removed the detail-first slogan section and the four-card
    // values banner from this page (2026-10-23) — both must stay gone.
    assert.equal(await page.locator('text=Why “detail-first” is not a slogan').count(), 0, 'detail-first section removed');
    assert.equal(await page.locator('#about .grid--4, [data-about-values]').count(), 0, 'four-card banner removed');

    // Desktop: portrait sits beside the story (to its right).
    const storyBox = await page.locator('#story').boundingBox();
    const cardBox = await page.locator('.founder-card').boundingBox();
    assert.ok(cardBox && storyBox && cardBox.x > storyBox.x, 'portrait is beside the story on desktop');
  } finally {
    await context.close();
  }

  // Mobile: the portrait leads the founder section so Hayli is immediately recognizable.
  const mobile = await open('/about/', 390, 900);
  try {
    const cardBox = await mobile.page.locator('.founder-card').boundingBox();
    const storyBox = await mobile.page.locator('#story').boundingBox();
    assert.ok(cardBox && storyBox && cardBox.y < storyBox.y, 'portrait leads on mobile');
  } finally {
    await mobile.context.close();
  }
});
