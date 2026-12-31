import type { KeyObject } from 'node:crypto';
import { signAssertion } from '../sdk/assertion.ts';
import { hashSecret, type Grants } from './grants.ts';
import type { Cache } from './cache.ts';
import { allowed, type Registry } from './registry.ts';

export function rateLimit(limit: number) {
  let minute = 0;
  const counts = new Map<string, number>();
  return (key: string): boolean => {
    const now = Math.floor(Date.now() / 60_000);
    if (now !== minute) {
      minute = now;
      counts.clear();
    }
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return count <= limit;
  };
}

export interface ApiOptions {
  cache: Cache;
  registry: Registry;
  grants: Grants;
  signingKey: KeyObject;
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

const error = (code: string, status: number) => json({ error: code }, status);

export function createApi({ registry, grants, signingKey, cache }: ApiOptions) {
  const underLimit = rateLimit(120);

  function authenticate(req: Request) {
    const key = /^Bearer (.+)$/.exec(
      req.headers.get('authorization') ?? '',
    )?.[1];
    if (!key) return null;
    const keyHash = hashSecret(key);
    return Object.keys(registry.apps).find(
      (id) => registry.apps[id]!.keyHash === keyHash,
    );
  }

  async function token(req: Request, appId: string) {
    const body = (await req.json().catch(() => null)) as {
      code?: unknown;
    } | null;
    if (typeof body?.code !== 'string') return error('INVALID_REQUEST', 400);
    const grant = grants.redeem(appId, body.code);
    if (!grant) return error('INVALID_CODE', 400);
    const { token, netId, scopes } = grant;
    return json({ token, netId, scope: scopes.join(' ') });
  }

  async function forward(req: Request, url: URL, appId: string, name: string) {
    const endpoint = Object.hasOwn(registry.endpoints, name)
      ? registry.endpoints[name]
      : null;
    if (!endpoint) return error('NOT_FOUND', 404);
    if (!allowed(registry, appId, name)) return error('FORBIDDEN', 403);

    let netId: string | undefined;
    if (endpoint.user) {
      const userToken = req.headers.get('tether-user-token');
      const grant = userToken ? grants.find(appId, userToken) : null;
      if (!grant) return error('INVALID_USER_TOKEN', 401);
      if (!grant.scopes.includes(name)) return error('FORBIDDEN', 403);
      netId = grant.netId;
    }

    const query = new URLSearchParams();
    for (const param of endpoint.params ?? []) {
      const value = url.searchParams.get(param);
      if (
        value === null ||
        url.searchParams.getAll(param).length !== 1 ||
        (param === 'season' && !/^\d{4}(0[1-9]|1[0-2])$/.test(value))
      )
        return error('INVALID_REQUEST', 400);
      query.set(param, value);
    }
    const path = query.size ? `${endpoint.path}?${query}` : endpoint.path;
    const provider = name.split('/')[0]!;
    const load = async () => {
      const assertion = signAssertion(signingKey, {
        aud: provider,
        app: appId,
        path,
        sub: netId,
      });
      const upstream = await fetch(
        new URL(path, registry.providers[provider]),
        {
          headers: { authorization: 'Bearer ' + assertion },
          redirect: 'error',
          signal: AbortSignal.timeout(10000),
        },
      );
      if (!upstream.ok && ![400, 404].includes(upstream.status)) throw Error();
      const control = upstream.headers.get('cache-control') ?? '';
      let ttl = endpoint.ttl ?? 0;
      if (
        /no-store|private|no-cache/i.test(control) ||
        upstream.headers.has('set-cookie') ||
        upstream.headers.has('vary')
      )
        ttl = 0;
      for (const match of control.matchAll(/(?:s-)?max-age\s*=\s*"?(\d+)/gi))
        ttl = Math.min(
          ttl,
          Number(match[1]) - Number(upstream.headers.get('age') ?? 0),
        );
      const expires = upstream.headers.get('expires');
      if (expires)
        ttl = Math.min(ttl, (Date.parse(expires) - Date.now()) / 1000);
      return { status: upstream.status, body: await upstream.json(), ttl };
    };
    const access = netId ? cache.watch(appId, netId, name) : null;
    try {
      const result = endpoint.ttl
        ? await cache.read(appId, netId, name, path, load)
        : await load();
      const active = netId
        ? grants.find(appId, req.headers.get('tether-user-token')!)
        : null;
      if (
        !allowed(registry, appId, name) ||
        (netId &&
          (!active || access?.revoked() || !active.scopes.includes(name)))
      )
        return error('FORBIDDEN', 403);
      return json(result.body, result.status);
    } catch {
      console.error('Provider request failed', provider);
      return error('UPSTREAM_ERROR', 502);
    } finally {
      access?.close();
    }
  }

  return async function api(req: Request, url: URL): Promise<Response> {
    const appId = authenticate(req);
    if (!appId) return error('INVALID_API_KEY', 401);
    if (!underLimit(appId)) return error('RATE_LIMITED', 429);
    if (req.method === 'POST' && url.pathname === '/connections') {
      const body = (await req.json().catch(() => null)) as {
        after: number;
      } | null;
      if (
        !body ||
        Object.keys(body).length !== 1 ||
        !Number.isSafeInteger(body.after) ||
        body.after < 0
      )
        return error('INVALID_REQUEST', 400);
      return json(grants.deliveries(appId, body.after));
    }
    if (req.method === 'POST' && url.pathname === '/connection') {
      const active = grants.find(
        appId,
        req.headers.get('tether-user-token') ?? '',
      );
      return active
        ? json({ netId: active.netId, scopes: active.scopes })
        : error('INVALID_USER_TOKEN', 401);
    }
    if (req.method === 'POST' && url.pathname === '/token')
      return token(req, appId);
    if (req.method === 'GET' && url.pathname.startsWith('/v1/'))
      return forward(req, url, appId, url.pathname.slice('/v1/'.length));
    return error('NOT_FOUND', 404);
  };
}
