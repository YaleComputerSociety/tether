import { createPrivateKey } from 'node:crypto';
import { accountHeader } from './account.ts';
import { createApi } from './api.ts';
import { openGrants, hashSecret } from './grants.ts';
import type { Registry } from './registry.ts';
import { createWeb } from './web.ts';
import { auth, type AuthOptions } from './auth.ts';
import * as config from './config.ts';
import { openDatabase } from './database.ts';

export interface TetherOptions extends AuthOptions {
  signingKey: string;
  databaseUrl: string;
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
export async function createTether(options: TetherOptions) {
  const production = process.env.NODE_ENV === 'production';
  const { registry, clientSecret, sessionSeconds = 3600 } = options;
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
    sessionSeconds > 2592000
  )
    throw Error('Invalid session or secret configuration');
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
  const sql = await openDatabase(options.databaseUrl);
  const grants = openGrants(sql, registry);
  const api = createApi({ registry, grants, signingKey });
  const web = createWeb(
    options,
    auth(sql, options),
    grants,
    accountHeader(options.yaliesUrl, signingKey, options.yalemojiApiKey),
  );
  const handle = async (req: Request) => {
    const url = new URL(req.url);
    let res: Response;
    try {
      if (url.pathname === '/health') {
        await sql`SELECT 1`;
        // Cloud Run names each release. Deploys use it to confirm which one answered.
        res = Response.json({ ok: true, revision: process.env.K_REVISION });
      } else if (
        ['/token', '/connection', '/connections'].includes(url.pathname) ||
        url.pathname.startsWith('/v1/')
      )
        res = await api(req, url);
      else res = await web(req, url);
    } catch (error) {
      // Messages can quote values, so log only the kind of failure.
      const { name, code } = error as Error & { code?: string };
      console.error('Request failed', name, code ?? '');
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
  return { fetch: handle, close: () => sql.close() };
}
if (import.meta.main) {
  function env(name: string) {
    const value = process.env[name];
    if (!value) throw Error('Missing ' + name);
    return value;
  }
  const tether = await createTether({
    ...config,
    databaseUrl: env('DATABASE_URL'),
    clientSecret: env('YALIES_TETHER_CLIENT_SECRET'),
    signingKey: env('SIGNING_KEY'),
    yalemojiApiKey: process.env.YALEMOJI_API_KEY,
  });
  const server = Bun.serve({
    port: Number(process.env.PORT ?? 4000),
    development: false,
    maxRequestBodySize: 16384,
    fetch: tether.fetch,
  });
  console.log('Tether listening on port', server.port);
  // Cloud Run sends this before stopping an instance. Finish open requests first.
  process.on('SIGTERM', async () => {
    await server.stop();
    await tether.close();
    process.exit(0);
  });
}
