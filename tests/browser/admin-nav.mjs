// Navigation helper for the ten-destination administrative workspace.
// Primary destinations own contextual secondary views, so tests navigate
// through the same path an operator uses instead of clicking hidden legacy
// buttons directly.

const PRIMARY_BY_VIEW = {
  overview: 'today',
  customers: 'customers',
  restrictions: 'customers',
  leads: 'sales',
  'quick-estimate': 'sales',
  commercial: 'sales',
  reviews: 'sales',
  promotions: 'sales',
  'address-reviews': 'sales',
  calendar: 'schedule',
  recurring: 'schedule',
  'new-booking': 'schedule',
  dispatch: 'schedule',
  jobs: 'work',
  finance: 'finance',
  gift: 'finance',
  employees: 'team',
  timekeeping: 'team',
  careers: 'team',
  documents: 'documents',
  reports: 'reports',
  pricing: 'settings',
  branches: 'settings',
  communications: 'settings',
  storage: 'settings',
  settings: 'settings',
};

const FIRST_VIEW_BY_PRIMARY = {
  today: 'overview',
  customers: 'customers',
  sales: 'leads',
  schedule: 'calendar',
  work: 'jobs',
  finance: 'finance',
  team: 'employees',
  documents: 'documents',
  reports: 'reports',
  settings: 'pricing',
};

export async function openAdminView(page, view) {
  const primary = PRIMARY_BY_VIEW[view] ?? view;
  const viewSection = page.locator(`[data-admin-view="${view}"]`);
  if (await viewSection.isVisible().catch(() => false)) return;
  const primaryButton = page.locator(`[data-admin-primary="${primary}"]`);
  await primaryButton.waitFor({ state: 'visible' });
  await primaryButton.click();
  if (FIRST_VIEW_BY_PRIMARY[primary] === view) {
    await viewSection.waitFor({ state: 'visible' });
    return;
  }
  const navButton = page.locator(`[data-admin-nav="${view}"]`);
  const toggle = page.locator('[data-admin-menu-toggle]');
  if (await toggle.isVisible().catch(() => false)) {
    const expanded = await toggle.getAttribute('aria-expanded');
    if (expanded !== 'true') await toggle.click();
    await page.waitForFunction(() => document.querySelector('.admin-sidebar')?.classList.contains('is-open'));
  }
  await navButton.waitFor({ state: 'visible' });
  await navButton.click();
  await viewSection.waitFor({ state: 'visible' });
}
