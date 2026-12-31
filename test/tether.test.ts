import { temporaryDatabase } from './postgres.ts';
import { identity } from '../examples/identity.ts';
import { createClient } from '../sdk/client.ts';
import { random } from '../src/grants.ts';
import { afterAll, expect, setSystemTime, spyOn, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { createTether } from '../src/server.ts';
import { verifyAssertion } from '../sdk/assertion.ts';
import { endpoints, products } from '../src/registry.ts';
import { hashSecret } from '../src/grants.ts';

spyOn(console, 'log').mockImplementation(() => {});

const TETHER = 'http://localhost:4000';
const CALLBACK = 'http://localhost:4002/callback';
const EVIL = 'http://evil.test';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');

const clientSecret = random();
let user = 'abc123';
const mock = identity(TETHER, clientSecret, () => user);
let calls = 0,
  status = 200;
let wait: Promise<void> | undefined;
const fake = Bun.serve({
  port: 0,
  async fetch(req) {
    const { pathname, search } = new URL(req.url);
    if (pathname.startsWith('/v3/')) return mock(req);
    calls++;
    await wait;

    const assertion = req.headers.get('authorization')!.replace('Bearer ', '');
    const claims = verifyAssertion(publicKey, assertion, {
      aud:
        pathname.startsWith('/yalies/') || pathname === '/api/tether/profile'
          ? 'yalies'
          : pathname.startsWith('/yaleclubs/')
            ? 'yaleclubs'
            : 'coursetable',
      path: pathname + search,
    });
    if (pathname === '/api/tether/profile' && claims?.app === 'tether')
      return Response.json({
        first_name: 'Jamie',
        last_name: 'Chen',
        other: 'private',
      });
    return Response.json(claims, { status: claims ? status : 401 });
  },
});
afterAll(async () => {
  fake.stop(true);
  await close();
});

function testApp(name: string) {
  return {
    name,
    keyHash: hashSecret(name),
    redirectUri: CALLBACK,
    endpoints: [
      'coursetable/friends',
      'coursetable/worksheet',
      'coursetable/public',
    ],
  };
}

const { fetch: tether, close } = await createTether({
  publicUrl: TETHER,
  yaliesUrl: fake.url.origin,
  clientSecret,
  signingKey: privateKey
    .export({ format: 'der', type: 'pkcs8' })
    .toString('base64'),
  databaseUrl: await temporaryDatabase(),
  registry: {
    providers: {
      coursetable: fake.url.origin,
      yalies: fake.url.origin,
      yaleclubs: fake.url.origin,
    },
    products: {
      ...products,
      yaleclubs: { ...products.yaleclubs!, available: true },
    },
    endpoints: {
      ...endpoints,
      'yalies/profile': {
        path: '/yalies/profile',
        user: true,
        description: 'Profile',
      },
      'yaleclubs/following': {
        path: '/yaleclubs/following',
        user: true,
        description: 'Followed clubs',
      },
      'coursetable/public': {
        user: false,
        path: '/public',
        description: 'Public',
      },
    },
    apps: {
      yalies: {
        ...testApp('yalies'),
        endpoints: [...testApp('yalies').endpoints, 'yaleclubs/following'],
      },
      coursetable: {
        ...testApp('coursetable'),
        endpoints: [
          'yalies/profile',
          'yaleclubs/following',
          'coursetable/public',
        ],
      },
      yaleclubs: {
        ...testApp('yaleclubs'),
        endpoints: [
          'yalies/profile',
          'coursetable/friends',
          'coursetable/worksheet',
          'coursetable/wishlist',
        ],
      },
    },
  },
});

const send = (path: string, init?: RequestInit) =>
  tether(new Request(TETHER + path, init));

const consentForm = {
  app: 'yalies',
  redirect_uri: CALLBACK,
  scope: 'coursetable/friends coursetable/worksheet',
  state: 'xyz',
};

async function signIn() {
  const { path, cookie } = await login();
  const res = await send(path, { headers: { cookie } });
  return res.headers.get('set-cookie')!.split(';')[0]!;
}

async function login(next = '/') {
  const start = await send(
    '/auth/yalies/start?' + new URLSearchParams({ next }),
  );
  const cookie = start.headers.get('set-cookie')!.split(';')[0]!;
  const res = await fetch(start.headers.get('location')!, {
    redirect: 'manual',
  });
  const callback = new URL(res.headers.get('location')!);
  return { cookie, path: callback.pathname + callback.search };
}
async function me(cookie: string) {
  return (await (
    await send('/api/me', { headers: { cookie } })
  ).json()) as import('../src/web.ts').Account;
}
async function mutate(
  cookie: string,
  changes: unknown,
  revision?: string,
  path = '/api/grants',
) {
  return send(path, {
    method: 'POST',
    headers: {
      cookie,
      origin: TETHER,
      'x-tether-revision': revision ?? (await me(cookie)).revision,
    },
    body: JSON.stringify({ products: changes }),
  });
}
async function submit(
  path: string,
  cookie: string,
  fields: object,
  origin = TETHER,
) {
  const form = new URLSearchParams({
    ...fields,
    revision: (await me(cookie)).revision,
  });
  for (const product of change(friends, sheet)) {
    form.append('product', product.id);
    for (const scope of product.scopes)
      form.append(
        scope === 'all' ? 'all' : 'endpoint',
        scope === 'all' ? product.id : scope,
      );
  }
  return send(path, {
    method: 'POST',
    headers: { cookie, origin },
    body: form.toString(),
  });
}

async function allowYalies() {
  const cookie = await signIn();
  const res = await submit('/authorize', cookie, consentForm);
  const callback = new URL(res.headers.get('location')!);
  return { cookie, code: callback.searchParams.get('code')! };
}

function exchange(code: string, apiKey = 'yalies') {
  return send('/token', {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ code }),
  });
}

async function connectYalies(subject = user) {
  const previous = user;
  user = subject;
  const { cookie, code } = await allowYalies().finally(() => {
    user = previous;
  });
  const res = await exchange(code);
  const { token } = (await res.json()) as { token: string };
  return { cookie, token };
}

function read(endpoint: string, token: string, apiKey = 'yalies') {
  return send(`/v1/${endpoint}`, {
    headers: {
      authorization: `Bearer ${apiKey}`,
      'tether-user-token': token,
    },
  });
}

test('signs a request for the student who allowed the app', async () => {
  const { token } = await connectYalies();
  const res = await read('coursetable/worksheet?season=202601&extra=1', token);

  expect(await res.json()).toMatchObject({
    sub: 'abc123',
    app: 'yalies',
    path: '/api/tether/worksheet?season=202601',
  });
});

test('blocks an endpoint the app is not registered for', async () => {
  const { token } = await connectYalies();

  expect((await read('coursetable/wishlist', token)).status).toBe(403);
});

test("one app cannot use another app's token", async () => {
  const { token } = await connectYalies();

  expect((await read('coursetable/friends', token, 'yaleclubs')).status).toBe(
    401,
  );
});

test('removing an app stops its token working', async () => {
  const { cookie, token } = await connectYalies();
  await mutate(cookie, disabled('yalies'));

  expect((await read('coursetable/friends', token)).status).toBe(401);
});

test('one busy student is limited without affecting others or the app', async () => {
  const busy = await connectYalies('busy123');
  const other = await connectYalies('calm123');
  // Limits reset each minute, so hold the clock still.
  setSystemTime(new Date());
  try {
    const request = async (token: string) =>
      (await read('coursetable/friends', token)).status;
    for (let i = 0; i < 60; i++) expect(await request(busy.token)).toBe(200);
    // Enough refused requests to exhaust the app's limit if they counted towards it.
    for (let i = 0; i < 3000; i++) expect(await request(busy.token)).toBe(429);
    expect(await request(other.token)).toBe(200);
  } finally {
    setSystemTime();
  }
});

test('a code only works once, for the app it was made for', async () => {
  const { code } = await allowYalies();

  expect((await exchange(code, 'coursetable')).status).toBe(400);
  expect((await exchange(code)).status).toBe(200);
  expect((await exchange(code)).status).toBe(400);
});

test('rejects a consent form posted from another site', async () => {
  const cookie = await signIn();
  const res = await submit('/authorize', cookie, consentForm, EVIL);

  expect(res.status).toBe(400);
});

test('never sends the student to an unregistered address', async () => {
  const cookie = await signIn();
  const form = { ...consentForm, redirect_uri: `${EVIL}/callback` };
  expect((await submit('/authorize', cookie, form)).status).toBe(400);

  for (const next of [EVIL, '//evil.test', '/\t/evil.test']) {
    const query = new URLSearchParams({ ticket: 'any', next });
    expect((await send(`/auth/yalies/start?${query}`)).status).toBe(400);
  }
});

const friends = 'coursetable/friends';
const sheet = 'coursetable/worksheet';
const profile = 'yalies/profile',
  clubs = 'yaleclubs/following';
const change = (...scopes: string[]) => [
  { id: 'yalies', enabled: true, scopes: [profile] },
  { id: 'coursetable', enabled: true, scopes },
  ...Object.keys(products)
    .filter((id) => products[id]!.grouped)
    .map((id) => ({ id, enabled: true, scopes: ['all'] })),
];
const disabled = (id: string) =>
  change(friends, sheet).map((p) =>
    p.id === id ? { id, enabled: false, scopes: [] } : p,
  );
const headers = (cookie: string) => ({ headers: { cookie } });
test('automatic sign-in, browser binding, state, replay, existing session and logout', async () => {
  const start = await send('/');
  const target = new URL(start.headers.get('location')!);
  expect(target.pathname).toBe('/v3/tether/authorize');
  expect(target.searchParams.get('code_challenge')).toHaveLength(43);
  expect(target.searchParams.get('state')).toHaveLength(43);
  expect(start.headers.get('referrer-policy')).toBe('no-referrer');
  const { path, cookie } = await login('/connect');
  expect((await send(path)).headers.get('location')).toBe('/auth/failed');
  expect(
    (await send(path + 'x', headers(cookie))).headers.get('location'),
  ).toBe('/auth/failed');
  const res = await send(path, headers(cookie));
  expect(res.headers.get('location')).toBe('/connect');
  expect((await send(path, headers(cookie))).headers.get('location')).toBe(
    '/auth/failed',
  );
  const session = res.headers.get('set-cookie')!.split(';')[0]!;
  expect((await send('/', headers(session))).status).toBe(200);
  expect((await me(session)).netId).toBe('abc123');
  await mutate(session, [], undefined, '/api/logout');
  expect((await send('/api/me', headers(session))).status).toBe(401);
});
test('rejects denial, bad codes and invalid identity', async () => {
  for (const scenario of ['denied', 'invalid', 'malformed']) {
    user = scenario === 'malformed' ? 'abc@bad' : 'abc123';
    const { path, cookie } = await login();
    user = 'abc123';
    const url = new URL(path, TETHER);
    if (scenario === 'denied') {
      url.searchParams.delete('code');
      url.searchParams.set('error', 'access_denied');
    }
    if (scenario === 'invalid') url.searchParams.set('code', 'bad');
    const res = await send(url.pathname + url.search, headers(cookie));
    expect(res.headers.get('location')).toBe('/auth/failed');
    expect(res.headers.has('set-cookie')).toBeFalse();
  }
});
test('expired transactions, sessions and codes fail closed', async () => {
  const { path, cookie } = await login();
  const active = await signIn();
  const { code } = await allowYalies();
  const clock = spyOn(Date, 'now').mockReturnValue(Date.now() + 3600001);
  try {
    expect((await send(path, headers(cookie))).headers.get('location')).toBe(
      '/auth/failed',
    );
    expect((await send('/api/me', headers(active))).status).toBe(401);
    expect((await exchange(code)).status).toBe(400);
  } finally {
    clock.mockRestore();
  }
});
test('same universal editor, atomic validation, stale tabs and saved defaults', async () => {
  user = 'new123';
  const cookie = await signIn();
  user = 'abc123';
  const initial = await me(cookie);
  expect(initial.first).toBeTrue();
  expect(
    initial.products.every(
      (p) => p.enabled && p.endpoints.every((e) => e.selected),
    ),
  ).toBeTrue();
  expect(JSON.stringify(initial)).not.toContain('keyHash');
  for (const path of [
    '/',
    '/connect',
    '/grants',
    '/authorize?' + new URLSearchParams(consentForm),
  ]) {
    const page = await (await send(path, headers(cookie))).text();
    expect(page).toContain('Discover more with connections');
    expect(page).toContain('Connect all');
    expect(page).not.toContain('Save connections');
    expect(page.match(/All eligible permissions/g)).toHaveLength(6);
    expect(page).not.toContain('Shared information');
    expect(page).not.toContain(initial.netId);
    expect(page).not.toContain('yalemoji.png');
    expect(page.match(/name="product"/g)).toHaveLength(8);
  }
  expect((await mutate(cookie, change(profile))).status).toBe(400);
  expect((await mutate(cookie, change(friends).slice(1))).status).toBe(400);
  expect((await me(cookie)).first).toBeTrue();
  expect(
    (await send('/connected', headers(cookie))).headers.get('location'),
  ).toBe('/');
  expect((await mutate(cookie, change(friends))).status).toBe(200);
  const done = await (await send('/connected', headers(cookie))).text();
  expect(done).toContain('You’re all set to start using connections');
  expect(done).toContain('Edit connections');
  const edit = await (await send('/', headers(cookie))).text();
  expect(edit).toContain('Save connections');
  expect(edit).not.toContain('Connect all');
  expect((await mutate(cookie, change(sheet), initial.revision)).status).toBe(
    409,
  );
  const saved = (await me(cookie)).products.find(
    (p) => p.id === 'coursetable',
  )!;
  expect(saved.endpoints.filter((e) => e.selected).map((e) => e.scope)).toEqual(
    [friends],
  );
  await mutate(cookie, disabled('yalies'));
  expect(
    (await me(cookie)).products.find((p) => p.id === 'yalies')?.enabled,
  ).toBeFalse();
});
test('reads are isolated by student, canonicalize queries and are never reused', async () => {
  const { token } = await connectYalies('fresh123');
  const start = calls;
  const res = await read(friends + '?ignored=1', token);
  expect(await res.json()).toMatchObject({ path: '/api/tether/friends' });
  await read(friends, token);
  expect(calls - start).toBe(2);
  expect((await read(sheet + '?season=bad', token)).status).toBe(400);
  expect(calls - start).toBe(2);
  const other = await connectYalies('xyz456');
  expect(await (await read(friends, other.token)).json()).toMatchObject({
    sub: 'xyz456',
  });
});
test('a token keeps working until it is revoked', async () => {
  const { token } = await connectYalies('years12');
  setSystemTime(new Date(Date.now() + 2 * 365 * 24 * 60 * 60 * 1000));
  try {
    expect((await read(friends, token)).status).toBe(200);
  } finally {
    setSystemTime();
  }
});
test('a provider failure does not affect the next read', async () => {
  const { token } = await connectYalies('fail123');
  status = 500;
  try {
    expect((await read(friends, token)).status).toBe(502);
  } finally {
    status = 200;
  }
  expect((await read(friends, token)).status).toBe(200);
});
test('revoking and restoring a scope cancels only its in-flight reads', async () => {
  const { cookie, token } = await connectYalies('race123');
  const worksheet = sheet + '?season=202601';
  const start = calls;
  let release!: () => void;
  wait = new Promise<void>((resolve) => (release = resolve));
  const revoked = read(friends, token);
  const retained = read(worksheet, token);
  try {
    for (let i = 0; i < 200 && calls < start + 2; i++) await Bun.sleep(2);
    expect(calls - start).toBe(2);
    expect((await mutate(cookie, change(sheet))).status).toBe(200);
    expect((await mutate(cookie, change(sheet, friends))).status).toBe(200);
  } finally {
    release();
    wait = undefined;
  }
  expect((await revoked).status).toBe(403);
  expect((await retained).status).toBe(200);
  expect((await read(friends, token)).status).toBe(200);
});
test('automatic SDK delivery, all six directions, background reads and two-way disable', async () => {
  user = 'tri123';
  const cookie = await signIn();
  const server = Bun.serve({ port: 0, hostname: 'localhost', fetch: tether });
  const client = (appId: string) =>
    createClient({
      tetherUrl: server.url.origin,
      appId,
      apiKey: appId,
      redirectUri: CALLBACK,
    });
  const apps = ['yalies', 'coursetable', 'yaleclubs'];
  const tokens: Record<string, string> = {};
  try {
    const cursors = await Promise.all(
      apps.map(async (app) => (await client(app).connections()).next),
    );
    expect(
      (await mutate(cookie, change(friends, sheet, 'coursetable/wishlist')))
        .status,
    ).toBe(200);
    await mutate(cookie, [], undefined, '/api/logout');
    for (const [i, app] of apps.entries()) {
      const sdk = client(app);
      const page = await sdk.connections(cursors[i]);
      expect(page.codes).toHaveLength(1);
      const { code } = page.codes[0]!;
      const result = await sdk.redeem(code);
      expect(result.netId).toBe(user);
      tokens[app] = result.token;
      expect((await sdk.connections(page.next)).codes).toEqual([]);
      expect((await sdk.status(result.token)).netId).toBe(user);
      for (const scope of [friends, profile, clubs].filter(
        (s) => !s.startsWith(app + '/'),
      )) {
        expect(await sdk.get(scope, result.token)).toMatchObject({
          app,
          sub: user,
        });
      }
    }
    const y = tokens.yalies!,
      c = tokens.coursetable!,
      l = tokens.yaleclubs!;
    expect((await read('coursetable/wishlist', y)).status).toBe(403);
    expect((await read('coursetable/wishlist', l, 'yaleclubs')).status).toBe(
      200,
    );
    const next = await signIn();
    await mutate(next, change(sheet));
    for (const [app, token] of [
      ['yalies', y],
      ['yaleclubs', l],
    ] as const) {
      expect((await read(friends, token, app)).status).toBe(403);
      expect((await read(sheet + '?season=202601', token, app)).status).toBe(
        200,
      );
    }
    await mutate(next, change());
    expect((await read(profile, c, 'coursetable')).status).toBe(200);
    await mutate(next, change(friends, sheet));
    const count = calls;
    await read(friends, y);
    expect(calls).toBe(count + 1);
    await mutate(next, disabled('yalies'));
    expect((await read(friends, y)).status).toBe(401);
    expect((await read(profile, c, 'coursetable')).status).toBe(403);
    expect((await read(profile, l, 'yaleclubs')).status).toBe(403);
    expect((await read(clubs, c, 'coursetable')).status).toBe(200);
    const again = await signIn();
    expect(
      (await me(again)).products.find((p) => p.id === 'yalies')?.enabled,
    ).toBeFalse();
    expect((await read(friends, y)).status).toBe(401);
  } finally {
    user = 'abc123';
    server.stop(true);
  }
});
test('no NetID credential lookup, no unsigned delivery or unapproved grants', async () => {
  for (const path of [
    '/connections',
    '/connection',
    '/connection/claim',
    '/token',
  ]) {
    const body = JSON.stringify({ netId: 'abc123' });
    const result = await send(path, {
      method: 'POST',
      headers: { authorization: 'Bearer yalies' },
      body,
    });
    expect(result.ok).toBeFalse();
  }
  expect(
    (await send('/connections', { method: 'POST', body: '{"after":0}' }))
      .status,
  ).toBe(401);
});
test('public service data requires only app authorization and stays isolated by consumer', async () => {
  const path = '/v1/coursetable/public';
  expect((await send(path)).status).toBe(401);
  const service = (app: string) =>
    send(path, { headers: { authorization: 'Bearer ' + app } });
  const start = calls;
  expect(await (await service('yalies')).json()).not.toHaveProperty('sub');
  await service('yalies');
  expect(await (await service('coursetable')).json()).toMatchObject({
    app: 'coursetable',
  });
  expect(calls - start).toBe(3);
});
test('legacy callback returns only selected requested scopes from the universal save', async () => {
  user = 'part123';
  const cookie = await signIn();
  user = 'abc123';
  const form = new URLSearchParams({
    ...consentForm,
    revision: (await me(cookie)).revision,
  });
  form.append('product', 'yalies');
  form.append('product', 'coursetable');
  form.append('endpoint', friends);
  const response = await send('/authorize', {
    method: 'POST',
    headers: { cookie, origin: TETHER },
    body: form,
  });
  const back = new URL(response.headers.get('location')!);
  expect(back.searchParams.get('state')).toBe(consentForm.state);
  const grant = (await (
    await exchange(back.searchParams.get('code')!)
  ).json()) as { token: string; scope: string };
  expect(grant.scope).toBe(friends);
  expect((await read(sheet + '?season=202601', grant.token)).status).toBe(403);
  expect((await read(friends, grant.token)).status).toBe(200);
});
test('account header uses the current session, even with sharing disabled', async () => {
  expect((await send('/api/name')).status).toBe(401);
  expect((await send('/api/avatar')).status).toBe(401);
  const cookie = await signIn();
  await mutate(cookie, disabled('yalies'));
  expect(await (await send('/api/name', headers(cookie))).json()).toEqual({
    name: 'Jamie Chen',
    initials: 'JC',
  });
  expect((await send('/api/avatar', headers(cookie))).status).toBe(404);
  expect(
    (await me(cookie)).products.find((p) => p.id === 'yalies')?.enabled,
  ).toBeFalse();
});
test('two saves from the same page cannot both win', async () => {
  user = 'tabs123';
  const cookie = await signIn();
  user = 'abc123';
  const { revision } = await me(cookie);
  const results = await Promise.all(
    [change(friends), change(sheet)].map((c) => mutate(cookie, c, revision)),
  );
  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
});
test('health reports the database, not just the process', async () => {
  expect(await (await send('/health')).json()).toEqual({ ok: true });
});
