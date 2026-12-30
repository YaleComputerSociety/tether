import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Grants } from './grants.ts';
import { html, page, redirect } from './html.ts';
import type { Registry } from './registry.ts';

const HOUR = 60 * 60;
const COOKIE = 'tether_session';

function createSessions(secure: boolean) {
  const key = randomBytes(32);
  const mac = (value: string) =>
    createHmac('sha256', key).update(value).digest('base64url');

  return {
    cookie(netId: string): string {
      const value = `${netId}.${Math.floor(Date.now() / 1000) + HOUR}`;
      return `${COOKIE}=${value}.${mac(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${HOUR}${secure ? '; Secure' : ''}`;
    },

    netId(req: Request): string | null {
      const match = new RegExp(
        `(?:^|; )${COOKIE}=(([a-z0-9]+)\\.(\\d+))\\.([\\w-]+)`,
      ).exec(req.headers.get('cookie') ?? '');
      if (!match) return null;
      const [, value, netId, expires, signature] = match;
      const expected = Buffer.from(mac(value!));
      const actual = Buffer.from(signature!);
      return actual.length === expected.length &&
        timingSafeEqual(actual, expected) &&
        Number(expires) > Date.now() / 1000
        ? netId!
        : null;
    },
  };
}

export interface WebOptions {
  publicUrl: string;
  casUrl: string;
  registry: Registry;
  grants: Grants;
}

const failed = (message: string, status = 400) =>
  page('Something went wrong', html`<p>${message}</p>`, status);

export function createWeb({ publicUrl, casUrl, registry, grants }: WebOptions) {
  const { origin, protocol } = new URL(publicUrl);
  const sessions = createSessions(protocol === 'https:');

  const service = (next: string) =>
    `${origin}/login/callback?next=${encodeURIComponent(next)}`;

  const signIn = (url: URL) =>
    redirect(
      `${casUrl}/login?service=${encodeURIComponent(service(url.pathname + url.search))}`,
    );

  async function signedIn(url: URL) {
    const next = url.searchParams.get('next') ?? '/grants';
    const ticket = url.searchParams.get('ticket');
    const target = URL.canParse(next, origin) ? new URL(next, origin) : null;
    if (!ticket || target?.origin !== origin)
      return failed('This sign-in link is broken. Please try again.');
    const res = await fetch(
      `${casUrl}/serviceValidate?${new URLSearchParams({ service: service(next), ticket })}`,
      { signal: AbortSignal.timeout(10_000) },
    );
    const netId = /<cas:user>\s*([a-z0-9]{2,8})\s*<\/cas:user>/.exec(
      await res.text(),
    )?.[1];
    if (!res.ok || !netId)
      return failed(
        'Yale did not confirm your sign-in. Please try again.',
        401,
      );
    return redirect(target.href, { 'set-cookie': sessions.cookie(netId) });
  }

  function accessRequest(params: URLSearchParams) {
    const id = params.get('app') ?? '';
    const app = Object.hasOwn(registry.apps, id) ? registry.apps[id] : null;
    const scope = params.get('scope') ?? '';
    const scopes = [...new Set(scope.split(' ').filter(Boolean))];
    const state = params.get('state');
    if (
      !app ||
      !state ||
      params.get('redirect_uri') !== app.redirectUri ||
      !scopes.length ||
      !scopes.every(
        (s) => app.endpoints.includes(s) && registry.endpoints[s]?.user,
      )
    )
      return null;
    return { id, app, scope, scopes, state };
  }

  function consent(url: URL, netId: string) {
    const request = accessRequest(url.searchParams);
    if (!request)
      return failed('The app that sent you here made a bad request.');
    const { id, app, scope, scopes, state } = request;
    const fields = { app: id, redirect_uri: app.redirectUri, scope, state };
    return page(
      `Connect ${app.name}`,
      html`<p>
          You are signed in as <b>${netId}</b>. ${app.name} wants to see:
        </p>
        <ul>
          ${scopes.map((s) => html`<li>${registry.endpoints[s]!.description}</li>`)}
        </ul>
        <form method="post" action="/authorize">
          ${Object.entries(fields).map(
            ([name, value]) =>
              html`<input type="hidden" name="${name}" value="${value}" />`,
          )}
          <button name="decision" value="allow">Allow</button>
          <button name="decision" value="deny">Cancel</button>
        </form>
        <p>
          You can undo this later at
          <a href="/grants">${origin}/grants</a>.
        </p>`,
    );
  }

  function decide(form: URLSearchParams, netId: string) {
    const request = accessRequest(form);
    if (!request)
      return failed('The app that sent you here made a bad request.');
    const back = new URL(request.app.redirectUri);
    back.searchParams.set('state', request.state);
    if (form.get('decision') === 'allow') {
      back.searchParams.set(
        'code',
        grants.approve(request.id, netId, request.scopes),
      );
    } else back.searchParams.set('error', 'access_denied');
    return redirect(back.href);
  }

  function connections(netId: string) {
    const list = grants.list(netId).map(
      ({ appId, scopes }) =>
        html`<h2>${registry.apps[appId]?.name ?? appId}</h2>
          <ul>
            ${scopes.map((s) => html`<li>${registry.endpoints[s]?.description ?? s}</li>`)}
          </ul>
          <form method="post" action="/grants/revoke">
            <input type="hidden" name="app" value="${appId}" />
            <button>Remove access</button>
          </form>`,
    );
    return page(
      'Connected apps',
      list.length
        ? html`<ul>
            ${list}
          </ul>`
        : html`<p>You have not connected any apps.</p>`,
    );
  }

  return async function web(req: Request, url: URL): Promise<Response> {
    const route = `${req.method} ${url.pathname}`;
    if (route === 'GET /login/callback') return signedIn(url);

    const netId = sessions.netId(req);
    if (route === 'GET /authorize')
      return netId ? consent(url, netId) : signIn(url);
    if (route === 'GET /grants')
      return netId ? connections(netId) : signIn(url);

    if (route === 'POST /authorize' || route === 'POST /grants/revoke') {
      if (!netId || req.headers.get('origin') !== origin)
        return failed(
          'Your session expired. Go back to the app and try again.',
        );
      const form = new URLSearchParams(await req.text());
      if (url.pathname === '/authorize') return decide(form, netId);
      grants.revoke(form.get('app') ?? '', netId);
      return redirect('/grants');
    }
    return failed('There is no page here.', 404);
  };
}
