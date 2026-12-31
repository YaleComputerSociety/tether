import { createPrivateKey } from 'node:crypto';
import { accountHeader } from './account.ts';
import { createApi } from './api.ts';
import { openDatabase, openGrants, hashSecret } from './grants.ts';
import { endpoints, type Registry } from './registry.ts';
import { createWeb } from './web.ts';
import { auth, type AuthOptions } from './auth.ts';
import { createCache } from './cache.ts';

export interface TetherOptions extends AuthOptions {
  signingKey: string;
  dbPath: string;
  yalemojiApiKey?: string;
  registry: Registry;
}
function origin(value: string, production: boolean) {
  const url = new URL(value);
  if (
    url.origin !== value ||
    (production && url.hostname.endsWith('.invalid')) ||
    !(
      url.protocol === 'https:' ||
      (!production &&
        url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    )
  )
    throw Error('Expected an exact HTTPS origin or local development URL');
  return value;
}
export function createTether(options: TetherOptions) {
  const production = process.env.NODE_ENV === 'production';
  const { registry, clientSecret, dbPath, sessionSeconds = 3600 } = options;
  for (const value of [
    options.publicUrl,
    options.yaliesUrl,
    ...Object.values(registry.providers),
  ])
    origin(value, production);
  if (
    clientSecret.length < 32 ||
    /\s/.test(clientSecret) ||
    clientSecret === options.signingKey ||
    !Number.isInteger(sessionSeconds) ||
    sessionSeconds < 1 ||
    sessionSeconds > 2592000 ||
    (production && dbPath === ':memory:')
  )
    throw Error('Invalid session, storage or secret configuration');
  const keys = new Set([
    hashSecret(clientSecret),
    hashSecret(options.signingKey),
  ]);
  if (options.yalemojiApiKey) {
    if (
      !/^ymk_[a-zA-Z0-9_-]{43}$/.test(options.yalemojiApiKey) ||
      keys.has(hashSecret(options.yalemojiApiKey))
    )
      throw Error('Invalid Yalemoji credential');
    keys.add(hashSecret(options.yalemojiApiKey));
  }
  for (const app of Object.values(registry.apps)) {
    if (app.redirectUri !== undefined) {
      const url = new URL(app.redirectUri);
      origin(url.origin, production);
      if (
        url.hash ||
        url.username ||
        url.password ||
        url.searchParams.has('code') ||
        url.searchParams.has('state') ||
        url.searchParams.has('error')
      )
        throw Error('Invalid callback');
    }
    if (!/^[a-f0-9]{64}$/.test(app.keyHash) || keys.has(app.keyHash))
      throw Error('Duplicate or invalid credential');
    keys.add(app.keyHash);
  }
  const signingKey = createPrivateKey({
    key: Buffer.from(options.signingKey, 'base64'),
    format: 'der',
    type: 'pkcs8',
  });
  if (signingKey.asymmetricKeyType !== 'ed25519')
    throw Error('Expected Ed25519');
  const db = openDatabase(dbPath);
  const cache = createCache();
  const grants = openGrants(db, registry, cache.invalidate);
  const api = createApi({ registry, grants, signingKey, cache });
  const web = createWeb(
    options,
    auth(db, options),
    grants,
    accountHeader(options.yaliesUrl, signingKey, options.yalemojiApiKey),
  );
  return async (req: Request) => {
    const url = new URL(req.url);
    let res: Response;
    try {
      if (url.pathname === '/healthz') res = Response.json({ ok: true });
      else if (
        ['/token', '/connection', '/connections'].includes(url.pathname) ||
        url.pathname.startsWith('/v1/')
      )
        res = await api(req, url);
      else res = await web(req, url);
    } catch {
      console.error('Request failed');
      res = Response.json({ error: 'INTERNAL_ERROR' }, { status: 500 });
    }
    res.headers.set('cache-control', 'private, no-store');
    res.headers.set('referrer-policy', 'no-referrer');
    res.headers.set('x-content-type-options', 'nosniff');
    res.headers.set('x-frame-options', 'DENY');
    res.headers.set(
      'content-security-policy',
      "default-src 'none'; img-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
    return res;
  };
}
if (import.meta.main) {
  function env(name: string) {
    const value = process.env[name];
    if (!value) throw Error('Missing ' + name);
    return value;
  }
  const port = Number(env('PORT'));
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error('Invalid PORT');
  const yaliesUrl = env('YALIES_API_URL');
  const enabled = (process.env.COURSETABLE_SCOPES ?? '')
    .split(/\s+/)
    .filter(Boolean);
  if (
    enabled.some(
      (scope) =>
        !Object.hasOwn(endpoints, scope) || !scope.startsWith('coursetable/'),
    ) ||
    new Set(enabled).size !== enabled.length
  )
    throw Error('Invalid COURSETABLE_SCOPES');
  const tether = createTether({
    publicUrl: env('PUBLIC_URL'),
    yaliesUrl,
    clientSecret: env('YALIES_TETHER_CLIENT_SECRET'),
    yalemojiApiKey: process.env.YALEMOJI_API_KEY,
    sessionSeconds: Number(process.env.SESSION_SECONDS ?? 3600),
    signingKey: env('SIGNING_KEY'),
    dbPath: env('DB_PATH'),
    registry: {
      providers: { coursetable: env('COURSETABLE_URL') },
      endpoints,
      apps: {
        yalies: {
          name: 'Yalies',
          keyHash: env('YALIES_API_KEY_HASH'),
          endpoints: enabled,
        },
      },
    },
  });
  Bun.serve({
    port,
    development: false,
    maxRequestBodySize: 16384,
    fetch: tether,
  });
  console.log('Tether listening on port', port);
}
