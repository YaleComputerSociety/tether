import type { accountHeader } from './account.ts';
import type { auth } from './auth.ts';
import { hashSecret, type Grants, type Selection } from './grants.ts';
import { html, redirect } from './html.ts';
import { catalog, type Registry } from './registry.ts';
import { connected, screen, permissions } from './views.ts';

async function model(
  registry: Registry,
  grants: Grants,
  netId: string,
  csrf: string,
) {
  const { selections, version } = await grants.preferences(netId);
  const { items, routes } = catalog(registry);
  const first = !version;
  const products = items.map((item) => {
    const saved = selections.find((p) => p.id === item.id);
    return {
      ...item,
      enabled: saved?.enabled ?? first,
      endpoints: item.endpoints.map((e) => ({
        ...e,
        selected: saved?.scopes.includes(e.scope) ?? first,
      })),
    };
  });
  return {
    netId,
    first,
    version,
    products,
    revision: hashSecret(JSON.stringify([csrf, version, items, routes])),
  };
}
export type Account = Awaited<ReturnType<typeof model>>;
const fail = (message: string, status = 400) =>
  screen(
    'Unable to continue',
    html`<p>${message}</p>
      <a href="/">Return to Tether</a>`,
    status,
  );
const error = (error: string, status = 400) =>
  Response.json({ error }, { status });
export function createWeb(
  { registry, publicUrl }: { registry: Registry; publicUrl: string },
  sessions: ReturnType<typeof auth>,
  grants: Grants,
  header: ReturnType<typeof accountHeader>,
) {
  // Legacy SDK redirects use the same editor. A requested scope never changes its defaults.
  function requestFields(p: URLSearchParams) {
    const app = p.get('app') ?? '';
    const state = p.get('state');
    const scope = p.get('scope');
    const redirect_uri = p.get('redirect_uri');
    const allowed = catalog(registry).routes[app];
    if (
      !Object.hasOwn(registry.apps, app) ||
      !state ||
      !scope ||
      !redirect_uri ||
      redirect_uri !== registry.apps[app]!.redirectUri ||
      ['state', 'scope', 'redirect_uri', 'app'].some(
        (k) => p.getAll(k).length !== 1,
      ) ||
      !scope.split(' ').every((s) => allowed?.includes(s))
    )
      return null;
    return { app, state, scope, redirect_uri };
  }
  return async (req: Request, url: URL) => {
    const path = url.pathname;
    const get = req.method === 'GET';
    if (
      get &&
      (path === '/style.css' ||
        path === '/ui.js' ||
        /^\/logos\/[a-z_]+\.(png|svg)$/.test(path))
    ) {
      const file = Bun.file(import.meta.dir + '/../public' + path);
      return (await file.exists())
        ? new Response(file)
        : fail('File unavailable.', 404);
    }
    if (get && path === '/auth/yalies/start')
      return sessions.start(url.searchParams.get('next') ?? '/');
    if (get && path === '/auth/yalies/callback')
      return (
        (await sessions.finish(req, url.searchParams)) ??
        redirect('/auth/failed')
      );
    if (get && path === '/auth/failed')
      return fail(
        'Yalies could not confirm your sign-in. Please try again.',
        401,
      );
    if (get && path === '/signed-out')
      return screen(
        'Signed out',
        html`<p>Your permissions are unchanged.</p>
          <a href="/">Sign in again</a>`,
      );
    const browser = [
      '/',
      '/grants',
      '/connect',
      '/connected',
      '/authorize',
    ].includes(path);
    const api = path.startsWith('/api/');
    if (!browser && !api) return fail('Page not found.', 404);
    const session = await sessions.session(req);
    if (!session)
      return get && browser
        ? sessions.start(path + url.search)
        : api
          ? error('SESSION_EXPIRED', 401)
          : fail('Your session expired.', 401);
    const { netId, csrf } = session;
    if (get && path === '/api/name') {
      const name = await header.name(netId);
      const words = name?.split(/\s+/) ?? [];
      const initials =
        words.length > 1 ? words[0]![0]! + words.at(-1)![0]! : (name ?? netId);
      return Response.json({
        name,
        initials: initials.slice(0, 2).toUpperCase(),
      });
    }
    if (get && path === '/api/avatar')
      return (
        (await header.avatar(netId)) ?? new Response(null, { status: 404 })
      );
    if (get && path === '/api/background')
      return (
        (await header.background(netId)) ?? new Response(null, { status: 404 })
      );
    const account = () => model(registry, grants, netId, csrf);
    if (get) {
      const data = await account();
      if (path === '/api/me') return Response.json(data);
      if (api) return error('NOT_FOUND', 404);
      if (path === '/authorize' && url.search) {
        const fields = requestFields(url.searchParams);
        if (!fields) return fail('Invalid application request.');
        return permissions(data, fields);
      }
      if (path === '/connected')
        return data.first ? redirect('/') : connected(data);
      return permissions(data);
    }
    // A no-referrer native form can send Origin: null. Require same-origin fetch metadata and the session-bound revision.
    const sameForm =
      path === '/authorize' &&
      req.headers.get('origin') === 'null' &&
      req.headers.get('sec-fetch-site') === 'same-origin';
    if (
      req.method !== 'POST' ||
      (!sameForm && req.headers.get('origin') !== publicUrl)
    )
      return api ? error('FORBIDDEN', 403) : fail('Invalid request.');
    const raw = await req.text();
    if (!(await sessions.session(req)))
      return api
        ? error('SESSION_EXPIRED', 401)
        : fail('Your session expired.', 401);
    const data = await account();
    if (path === '/authorize') {
      const p = new URLSearchParams(raw);
      if (p.get('revision') !== data.revision)
        return fail('Permissions changed. Restart the request.', 409);
      const fields = requestFields(p);
      if (!fields) return fail('Invalid application request.');
      const choices = data.products.map(({ id }) => ({
        id,
        enabled: p.getAll('product').includes(id),
        scopes: p.getAll('all').includes(id)
          ? ['all']
          : p.getAll('endpoint').filter((s) => s.startsWith(id + '/')),
      }));
      const result = await grants.update(netId, choices, data.version);
      if (result === 'stale')
        return fail('Permissions changed. Restart the request.', 409);
      if (result === 'invalid') return fail('Invalid selection.');
      const back = new URL(fields.redirect_uri);
      back.searchParams.set('state', fields.state);
      const grant = await grants.current(fields.app, netId);
      const scopes = fields.scope
        .split(' ')
        .filter((s) => grant?.scopes.includes(s));
      if (scopes.length)
        back.searchParams.set(
          'code',
          await grants.issue(fields.app, netId, scopes),
        );
      else back.searchParams.set('error', 'access_denied');
      return redirect(back.href);
    }
    if (req.headers.get('x-tether-revision') !== data.revision)
      return error('STALE_REVISION', 409);
    if (path === '/api/logout')
      return Response.json(
        { ok: true },
        { headers: { 'set-cookie': await sessions.logout(req) } },
      );
    if (path !== '/api/grants') return error('NOT_FOUND', 404);
    let products: Selection[];
    try {
      products = JSON.parse(raw).products;
    } catch {
      return error('INVALID_REQUEST');
    }
    const result = await grants.update(netId, products, data.version);
    if (result === 'stale') return error('STALE_REVISION', 409);
    if (result === 'invalid') return error('INVALID_SELECTION');
    return Response.json(await account());
  };
}
