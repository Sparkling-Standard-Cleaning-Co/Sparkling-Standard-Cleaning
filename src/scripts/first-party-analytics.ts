// First-party consent-gated visitor and funnel events.
// Runs alongside existing GA4/GTM analytics but stores anonymous first-party
// aggregates in D1 so the owner can see site conversion intelligence without a
// third-party dependency or personal data.

interface FirstPartyWindow {
  pccFirstParty?: {
    enqueue(name: string, metadata?: Record<string, unknown>): void;
    flush(): void;
  };
  pccConsent?: {
    granted(): boolean;
  };
}

function firstPartyWindow(): FirstPartyWindow {
  return window as unknown as FirstPartyWindow;
}

interface QueuedEvent {
  name: string;
  path: string;
  metadata?: Record<string, unknown>;
}

const queue: QueuedEvent[] = [];
let flushTimer: number | null = null;
let attributionSent = false;
let sessionReady = false;

function demoActive(): boolean {
  try {
    return document.cookie.includes('ss_demo_hint=1');
  } catch {
    return false;
  }
}

function consentGranted(): boolean {
  try {
    return firstPartyWindow().pccConsent?.granted() === true;
  } catch {
    return false;
  }
}

function safePath(): string {
  try {
    return window.location.pathname.slice(0, 160) || '/';
  } catch {
    return '/';
  }
}

function attributionPayload(): Record<string, unknown> {
  if (attributionSent) return {};
  attributionSent = true;
  let referrerHost = '';
  let utm: Record<string, string> = {};
  try {
    if (document.referrer) referrerHost = new URL(document.referrer).hostname;
    const params = new URLSearchParams(window.location.search);
    utm = {};
    for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term']) {
      const value = params.get(key);
      if (value) utm[key] = value.slice(0, 80);
    }
  } catch {
    referrerHost = '';
  }
  return {
    landingPath: safePath(),
    referrerHost,
    ...(Object.keys(utm).length ? { utm } : {}),
  };
}

async function send(body: Record<string, unknown>): Promise<void> {
  const response = await fetch('/api/analytics', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    credentials: 'same-origin',
    keepalive: true,
    body: JSON.stringify(body),
  });
  if (response.ok) sessionReady = true;
}

function flush(): void {
  if (flushTimer !== null) {
    window.clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (!consentGranted() || demoActive()) {
    queue.length = 0;
    return;
  }
  const events = queue.splice(0, 20);
  if (events.length === 0) return;
  const payload: Record<string, unknown> = {
    consent: true,
    events: events.map((event) => ({
      name: event.name,
      path: event.path,
      ...(event.metadata ? { metadata: event.metadata } : {}),
    })),
  };
  if (!sessionReady) payload.attribution = attributionPayload();
  void send(payload).catch(() => {
    // Analytics is best-effort and must never interrupt the visitor.
  });
}

function schedule(): void {
  if (flushTimer !== null) return;
  flushTimer = window.setTimeout(() => {
    flushTimer = null;
    flush();
  }, 900);
}

function enqueue(name: string, metadata?: Record<string, unknown>): void {
  if (!consentGranted() || demoActive()) return;
  queue.push({ name, path: safePath(), ...(metadata ? { metadata } : {}) });
  if (queue.length >= 15) flush();
  else schedule();
}

firstPartyWindow().pccFirstParty = { enqueue, flush };

let pageViewRecorded = false;
function recordPageView(): void {
  if (pageViewRecorded) return;
  pageViewRecorded = true;
  enqueue('page_view');
  flush();
}

window.addEventListener('pcc:consent', (event) => {
  const detail = (event as CustomEvent<{ analytics?: boolean }>).detail;
  if (detail?.analytics === true) {
    recordPageView();
    return;
  }
  if (detail?.analytics === false) {
    queue.length = 0;
    attributionSent = false;
    sessionReady = false;
    void send({ consent: false }).catch(() => undefined);
  }
});

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    if (consentGranted()) recordPageView();
  });
} else if (consentGranted()) {
  recordPageView();
}
