import { isPreviewHost, previewApiBlocked } from '../src/lib/env/preview.ts';
import {
  E2E_SESSION_ENDPOINT,
  authorizeE2ERequest,
  e2eConfigured,
} from '../src/lib/env/preview-e2e.ts';
import {
  applyCareersBranchVisibility,
  applyTampaPageVisibility,
  applyTampaVisibility,
  isCareersPublicPath,
  isProductionPublicHost,
  isTampaPublicPath,
  tampaPubliclyEnabled,
} from '../src/lib/branches/public-visibility.ts';
import type { D1Database } from '../src/lib/admin/d1.ts';

interface PagesContext {
  request: Request;
  env: {
    DB?: D1Database;
    E2E_ALLOWED_HOSTS?: string;
    E2E_AUTH_TOKEN?: string;
  };
  next(): Promise<Response>;
}

const PREVIEW_HEADERS = {
  'X-Robots-Tag': 'noindex, nofollow',
  'Cache-Control': 'no-store, max-age=0',
  'Referrer-Policy': 'no-referrer',
};

function previewResponse(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...PREVIEW_HEADERS,
    },
  });
}

export async function onRequest(context: PagesContext): Promise<Response> {
  const url = new URL(context.request.url);
  if (isProductionPublicHost(url.hostname)) {
    const tampaEnabled = await tampaPubliclyEnabled(context.env.DB);
    if (isTampaPublicPath(url.pathname)) {
      const response = await context.next();
      if (!tampaEnabled) {
        return new Response(response.body, {
          status: response.status,
          headers: { ...Object.fromEntries(response.headers), 'Cache-Control': 'no-store' },
        });
      }
      const html = await response.text();
      return new Response(applyTampaPageVisibility(html, true), {
        status: response.status,
        headers: { ...Object.fromEntries(response.headers), 'Cache-Control': 'no-store' },
      });
    }
    if (url.pathname === '/sitemap-0.xml') {
      const response = await context.next();
      if (!tampaEnabled) return response;
      let xml = await response.text();
      if (!xml.includes('/locations/tampa-bay/')) {
        xml = xml.replace(
          '</urlset>',
          '<url><loc>https://sparkling-standard.com/locations/tampa-bay/</loc></url></urlset>',
        );
      }
      return new Response(xml, {
        status: response.status,
        headers: { ...Object.fromEntries(response.headers), 'Cache-Control': 'no-store' },
      });
    }
    if (url.pathname === '/service-area/' || url.pathname === '/service-area') {
      const response = await context.next();
      const html = await response.text();
      return new Response(applyTampaVisibility(html, tampaEnabled), {
        status: response.status,
        headers: { ...Object.fromEntries(response.headers), 'Cache-Control': 'no-store' },
      });
    }
    if (isCareersPublicPath(url.pathname)) {
      const response = await context.next();
      const html = await response.text();
      return new Response(applyCareersBranchVisibility(html, tampaEnabled), {
        status: response.status,
        headers: { ...Object.fromEntries(response.headers), 'Cache-Control': 'no-store' },
      });
    }
  }
  if (!isPreviewHost(url.hostname)) return context.next();

  const e2eHost = e2eConfigured(context.env, url.hostname);
  const isSessionExchange = url.pathname === E2E_SESSION_ENDPOINT;

  if (isSessionExchange) {
    if (!e2eHost) return previewResponse(503, JSON.stringify({ ok: false, error: 'preview_read_only' }));
    const response = await context.next();
    const output = new Response(response.body, response);
    for (const [name, value] of Object.entries(PREVIEW_HEADERS)) {
      output.headers.set(name, value);
    }
    return output;
  }

  if (previewApiBlocked(url.pathname)) {
    const authorized = e2eHost
      ? await authorizeE2ERequest({
          hostname: url.hostname,
          pathname: url.pathname,
          method: context.request.method,
          env: context.env,
          tokenHeader: context.request.headers.get('x-e2e-token'),
          cookieHeader: context.request.headers.get('Cookie'),
          origin: context.request.headers.get('Origin'),
        })
      : null;
    if (!authorized) {
      return previewResponse(503, JSON.stringify({ ok: false, error: 'preview_read_only' }));
    }
  }

  const response = await context.next();
  const output = new Response(response.body, response);
  for (const [name, value] of Object.entries(PREVIEW_HEADERS)) {
    output.headers.set(name, value);
  }
  return output;
}
