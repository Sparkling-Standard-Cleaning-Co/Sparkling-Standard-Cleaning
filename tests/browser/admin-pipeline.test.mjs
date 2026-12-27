// Sales pipeline browser coverage: board/list views, stage moves (including
// lost-reason prompt), follow-up editing, filters, task creation and lead detail.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { openAdminView } from './admin-nav.mjs';

const PORT = 4658;
const BASE = `http://localhost:${PORT}`;
let server;
let browser;

async function waitForCondition(predicate, timeout = 10000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (predicate()) return;
      lastError = undefined;
    } catch (error) {
      lastError = error;
    }
    await delay(50);
  }
  if (lastError) throw lastError;
  assert.ok(predicate());
}

before(async () => {
  server = spawn(process.execPath, ['tests/browser/preview-server.mjs', 'preview', '--port', String(PORT)], {
    stdio: 'ignore',
    windowsHide: true,
  });
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      if ((await fetch(BASE + '/', { signal: AbortSignal.timeout(1500) })).ok) {
        browser = await chromium.launch();
        return;
      }
    } catch {
      // not ready
    }
    await delay(500);
  }
  throw new Error('preview server did not become ready');
});

after(async () => {
  await browser?.close();
  server?.kill();
});

test('sales pipeline board and list manage stages, follow-ups, contacts, tasks and detail', async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  const stageLabels = {
    new: 'New inquiry',
    contacted: 'Contacted',
    estimate_preparing: 'Estimate in preparation',
    estimate_sent: 'Estimate sent',
    follow_up: 'Follow-up required',
    won: 'Won',
    lost: 'Lost',
    nurture: 'Nurture',
  };
  const leads = [
    {
      id: 'lead_new',
      customer_id: 'cust_1',
      branch_id: 'branch_pensacola',
      request_type: 'residential_estimate',
      status: 'new',
      source: 'website',
      quote_reference: 'SS-PIPE-001',
      pipeline_stage: 'new',
      stage_label: 'New inquiry',
      owner_admin_user_id: 'admin_owner',
      owner_name: 'Owner',
      next_action: 'Call back',
      follow_up_at: '2026-12-24',
      follow_up_overdue: true,
      estimated_value_cents: 27500,
      lost_reason: '',
      last_contact_at: null,
      last_communication_at: null,
      service_label: 'Deep Cleaning',
      customer_name: 'Pat Pipeline',
      property_address: '10 Pipeline Way, Pensacola, FL, 32502',
      latest_estimate_id: null,
      latest_estimate_reference: null,
      latest_estimate_total_cents: null,
      open_task_count: 1,
      next_task_due: '2026-12-25',
      created_at: '2026-12-20T12:00:00.000Z',
      updated_at: '2026-12-20T12:00:00.000Z',
    },
    {
      id: 'lead_quoted',
      customer_id: 'cust_2',
      branch_id: 'branch_pensacola',
      request_type: 'reservation_request',
      status: 'quoted',
      source: 'google',
      quote_reference: 'SS-PIPE-002',
      pipeline_stage: 'estimate_sent',
      stage_label: 'Estimate sent',
      owner_admin_user_id: null,
      owner_name: null,
      next_action: 'Send revised estimate',
      follow_up_at: '2026-12-28',
      follow_up_overdue: false,
      estimated_value_cents: 30000,
      lost_reason: '',
      last_contact_at: '2026-12-22T15:00:00.000Z',
      last_communication_at: null,
      service_label: 'Move-Out Cleaning',
      customer_name: 'Quinn Quoted',
      property_address: '20 Quote Ave, Pensacola, FL, 32502',
      latest_estimate_id: 'est_1',
      latest_estimate_reference: 'EST-QUOTED-1',
      latest_estimate_total_cents: 30000,
      open_task_count: 0,
      next_task_due: null,
      created_at: '2026-12-19T12:00:00.000Z',
      updated_at: '2026-12-19T12:00:00.000Z',
    },
  ];
  const owners = [
    { id: 'admin_owner', display_name: 'Owner', role_id: 'owner', branch_id: null },
  ];
  const pipelinePosts = [];
  const taskPosts = [];
  const pipelineQueries = [];
  const stages = Object.entries(stageLabels).map(([id, label]) => ({
    id,
    label,
    closed: id === 'won' || id === 'lost',
  }));
  const pipelineSummary = () => {
    const byStage = Object.fromEntries(stages.map((stage) => [stage.id, { count: 0, valueCents: 0 }]));
    let openCount = 0;
    let openValueCents = 0;
    let overdueFollowUps = 0;
    let unassigned = 0;
    for (const lead of leads) {
      byStage[lead.pipeline_stage].count += 1;
      byStage[lead.pipeline_stage].valueCents += lead.estimated_value_cents ?? 0;
      if (!['won', 'lost'].includes(lead.pipeline_stage)) {
        openCount += 1;
        openValueCents += lead.estimated_value_cents ?? 0;
        if (!lead.owner_admin_user_id) unassigned += 1;
        if (lead.follow_up_overdue) overdueFollowUps += 1;
      }
    }
    return { total: leads.length, openCount, openValueCents, overdueFollowUps, unassigned, byStage };
  };

  await page.route('**/api/admin/auth*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        configured: true,
        setupRequired: false,
        authenticated: true,
        actor: { id: 'admin_owner', email: 'owner@example.test', name: 'Owner', role: 'owner', branchId: null, permissions: ['*'], mfaEnabled: false },
        csrf: 'csrf-test',
      }),
    }),
  );
  await page.route('**/api/admin/overview*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, counts: {}, alerts: [], recentLeads: [] }) }),
  );
  await page.route('**/api/admin/pipeline**', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'POST') {
      const body = request.postDataJSON();
      pipelinePosts.push(body);
      const lead = leads.find((entry) => entry.id === body.leadId);
      if (body.action === 'update_stage' && lead) {
        lead.pipeline_stage = body.stage;
        lead.stage_label = stageLabels[body.stage];
        lead.follow_up_overdue = false;
        if (body.stage === 'lost') lead.lost_reason = body.lostReason ?? '';
      }
      if (body.action === 'update_details' && lead) {
        lead.owner_admin_user_id = body.ownerAdminUserId || null;
        lead.owner_name = body.ownerAdminUserId ? 'Owner' : null;
        lead.next_action = body.nextAction ?? '';
        lead.follow_up_at = body.followUpAt || null;
        lead.estimated_value_cents = body.estimatedValueCents;
      }
      if (body.action === 'log_contact' && lead) {
        lead.last_contact_at = '2026-12-25T16:00:00.000Z';
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    }
    if (url.searchParams.get('id')) {
      const lead = leads.find((entry) => entry.id === url.searchParams.get('id')) ?? leads[0];
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          lead: {
            ...lead,
            payload: { service_label: lead.service_label },
            pipeline_stage: lead.pipeline_stage,
            estimated_value_cents: lead.estimated_value_cents,
          },
          history: [
            { id: 'h1', from_stage: 'new', to_stage: 'estimate_sent', note: 'Sent initial estimate', lost_reason: '', changed_by_name: 'Owner', created_at: '2026-12-21T12:00:00.000Z' },
          ],
          tasks: [
            { id: 'task_link', title: 'Follow up on estimate', status: 'open', due_date: '2026-12-26' },
          ],
          estimates: [
            { id: 'est_1', quote_reference: 'EST-QUOTED-1', status: 'quoted', total_cents: 30000, created_at: '2026-12-21T12:00:00.000Z' },
          ],
          communications: [
            { id: 'comm_1', channel: 'email', direction: 'outbound', status: 'delivered', subject: 'Your estimate', created_at: '2026-12-21T12:05:00.000Z' },
          ],
          appointments: [],
          canWrite: true,
        }),
      });
    }
    pipelineQueries.push(url.search);
    const owner = url.searchParams.get('owner') ?? '';
    const followUp = url.searchParams.get('followUp') ?? '';
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    let visible = [...leads];
    if (owner === 'unassigned') visible = visible.filter((lead) => !lead.owner_admin_user_id);
    else if (owner) visible = visible.filter((lead) => lead.owner_admin_user_id === owner);
    if (followUp === 'overdue') visible = visible.filter((lead) => lead.follow_up_overdue);
    if (q) visible = visible.filter((lead) => JSON.stringify(lead).toLowerCase().includes(q));
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, leads: visible, summary: pipelineSummary(), owners, canWrite: true, stages }),
    });
  });
  await page.route('**/api/admin/tasks**', (route) => {
    if (route.request().method() === 'POST') {
      taskPosts.push(route.request().postDataJSON());
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, tasks: [], total: 0, summary: { open: 0, overdue: 0, dueToday: 0 }, canWrite: true }) });
  });
  await page.route('**/api/admin/leads**', (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'GET' && url.searchParams.get('id')) {
      const lead = leads.find((entry) => entry.id === url.searchParams.get('id')) ?? leads[0];
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          lead: {
            id: lead.id,
            request_type: lead.request_type,
            status: lead.status,
            customer_id: lead.customer_id,
            first_name: 'Pat',
            last_name: 'Pipeline',
            quote_reference: lead.quote_reference,
            delivery_status: 'sent',
            created_at: lead.created_at,
            payload: { service_label: lead.service_label, email: 'pat@example.test' },
          },
          audit: [],
        }),
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, leads: [], total: 0, limit: 25, offset: 0 }) });
  });

  try {
    await page.goto(BASE + '/admin/', { waitUntil: 'load' });
    await page.locator('[data-admin-app]').waitFor({ state: 'visible' });
    await openAdminView(page, 'leads');
    await page.locator('[data-admin-pipeline] [data-pipeline-card="lead_new"]').waitFor();

    // Board shows all eight stages, summary values and opportunity details.
    assert.equal(await page.locator('.admin-pipeline-column').count(), 8);
    const summaryText = (await page.locator('[data-pipeline-summary]').innerText()) ?? '';
    assert.match(summaryText, /2/);
    assert.match(summaryText, /\$575\.00/);
    const newCard = await page.locator('[data-pipeline-card="lead_new"]').innerText();
    assert.match(newCard, /Pat Pipeline/);
    assert.match(newCard, /Deep Cleaning/);
    assert.match(newCard, /\$275\.00/);
    assert.match(newCard, /Call back/);
    assert.match(newCard, /Overdue/);
    assert.match(newCard, /Owner/);

    // Move stage to contacted.
    await page.locator('[data-pipeline-stage-select="lead_new"]').selectOption('contacted');
    await waitForCondition(() => pipelinePosts.some((entry) => entry.action === 'update_stage' && entry.leadId === 'lead_new' && entry.stage === 'contacted'));
    assert.ok(pipelinePosts.some((entry) => entry.action === 'update_stage' && entry.leadId === 'lead_new' && entry.stage === 'contacted'));
    await page.locator('[data-pipeline-column="contacted"] [data-pipeline-card="lead_new"]').waitFor();

    // Moving to lost requires a lost reason through the branded dialog.
    await page.locator('[data-pipeline-stage-select="lead_new"]').selectOption('lost');
    await page.locator('[data-admin-dialog][open]').waitFor({ state: 'visible' });
    await page.locator('[data-admin-dialog-body] input').fill('Chose another provider');
    await page.locator('[data-admin-dialog-confirm]').click();
    await waitForCondition(() => pipelinePosts.some((entry) => entry.action === 'update_stage' && entry.leadId === 'lead_new' && entry.stage === 'lost' && entry.lostReason === 'Chose another provider'));
    assert.ok(
      pipelinePosts.some(
        (entry) =>
          entry.action === 'update_stage' &&
          entry.leadId === 'lead_new' &&
          entry.stage === 'lost' &&
          entry.lostReason === 'Chose another provider',
      ),
    );
    await page.locator('[data-pipeline-column="lost"] [data-pipeline-card="lead_new"]').getByText(/Chose another provider/).waitFor();

    // Compact cards open the opportunity drawer for follow-up, contact and task actions.
    const quotedCard = page.locator('[data-pipeline-card="lead_quoted"]');
    await quotedCard.locator('[data-pipeline-open]').click();
    const drawer = page.locator('[data-pipeline-drawer][open]');
    await drawer.locator('[data-pipeline-drawer-body] h3').getByText('Quinn Quoted').waitFor();
    await drawer.locator('select[name="ownerAdminUserId"]').selectOption('admin_owner');
    await drawer.locator('input[name="nextAction"]').fill('Confirm walkthrough');
    await drawer.locator('input[name="followUpAt"]').fill('2026-12-30');
    await drawer.locator('input[name="estimatedValue"]').fill('325.50');
    await drawer.locator('button[type="submit"]').click();
    await waitForCondition(() => pipelinePosts.some((entry) => entry.action === 'update_details' && entry.leadId === 'lead_quoted'));
    const detailPost = pipelinePosts.find((entry) => entry.action === 'update_details' && entry.leadId === 'lead_quoted');
    assert.ok(detailPost);
    assert.equal(detailPost.ownerAdminUserId, 'admin_owner');
    assert.equal(detailPost.nextAction, 'Confirm walkthrough');
    assert.equal(detailPost.followUpAt, '2026-12-30');
    assert.equal(detailPost.estimatedValueCents, 32550);

    // Log contact creates a history record and updates last contact.
    await drawer.locator('[data-pipeline-log-contact="lead_quoted"]').click();
    await page.locator('[data-admin-dialog][open]').waitFor({ state: 'visible' });
    await page.locator('[data-admin-dialog-body] input').fill('Left voicemail');
    await page.locator('[data-admin-dialog-confirm]').click();
    await waitForCondition(() => pipelinePosts.some((entry) => entry.action === 'log_contact' && entry.leadId === 'lead_quoted' && entry.note === 'Left voicemail'));
    assert.ok(pipelinePosts.some((entry) => entry.action === 'log_contact' && entry.leadId === 'lead_quoted' && entry.note === 'Left voicemail'));

    // Create a pipeline task linked to the lead.
    await drawer.locator('[data-pipeline-task="lead_quoted"]').click();
    await page.locator('[data-admin-dialog][open]').waitFor({ state: 'visible' });
    await page.locator('[data-admin-dialog-body] input').fill('Prepare estimate follow-up');
    await page.locator('[data-admin-dialog-confirm]').click();
    await waitForCondition(() => taskPosts.some((entry) => entry.action === 'create' && entry.leadId === 'lead_quoted' && entry.title === 'Prepare estimate follow-up'));
    assert.ok(taskPosts.some((entry) => entry.action === 'create' && entry.leadId === 'lead_quoted' && entry.title === 'Prepare estimate follow-up'));

    await drawer.locator('[data-pipeline-drawer-close]').click();

    // List view and filters use the same API and persist the view toggle.
    await page.locator('[data-pipeline-view-toggle="list"]').click();
    await page.locator('.admin-pipeline-list').waitFor({ state: 'visible' });
    const listText = (await page.locator('.admin-pipeline-list').innerText()) ?? '';
    assert.match(listText, /Pat Pipeline/);
    assert.match(listText, /Quinn Quoted/);
    await page.locator('[data-admin-view="leads"]').getByText('Quinn Quoted').waitFor();
    // Lead list is still present below the pipeline.
    await page.locator('[data-admin-leads]').waitFor();

    pipelineQueries.length = 0;
    await page.locator('[data-pipeline-filter-owner]').selectOption('unassigned');
    await waitForCondition(() => pipelineQueries.some((query) => query.includes('owner=unassigned')));
    assert.ok(pipelineQueries.some((query) => query.includes('owner=unassigned')));
    await page.locator('[data-pipeline-filter-owner]').selectOption('admin_owner');
    await page.locator('[data-pipeline-filter-followup]').selectOption('overdue');
    await waitForCondition(() => pipelineQueries.some((query) => query.includes('followUp=overdue')));
    assert.ok(pipelineQueries.some((query) => query.includes('followUp=overdue')));
    await page.locator('[data-pipeline-filter-owner]').selectOption('');
    await page.locator('[data-pipeline-filter-followup]').selectOption('');
    await page.locator('.admin-pipeline-list').getByText('Quinn Quoted').waitFor();

    // The list opens the same opportunity drawer; the inquiry record remains one action away.
    await page.locator('.admin-pipeline-list [data-pipeline-open]').first().click();
    await page.locator('[data-pipeline-drawer][open] [data-admin-action="lead-open"]').click();
    const leadDetail = page.locator('[data-admin-lead-detail]');
    await leadDetail.locator('[data-lead-pipeline]').waitFor({ state: 'visible' });
    const detailText = (await leadDetail.innerText()) ?? '';
    assert.match(detailText, /Pipeline/);
    assert.match(detailText, /Stage history/);
    assert.match(detailText, /Sent initial estimate/);
    assert.match(detailText, /Follow up on estimate/);
    assert.match(detailText, /EST-QUOTED-1/);
    assert.match(detailText, /Your estimate/);
    assert.equal(pageErrors.length, 0, pageErrors.join('\n'));
  } finally {
    await context.close();
  }
});
