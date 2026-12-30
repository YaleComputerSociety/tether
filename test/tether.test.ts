import { afterAll, expect, setSystemTime, spyOn, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { createTether } from '../src/server.ts';
import { verifyAssertion } from '../sdk/assertion.ts';
import { endpoints } from '../src/registry.ts';
import { hashSecret } from '../src/grants.ts';

spyOn(console, 'log').mockImplementation(() => {});

const TETHER = 'http://tether.test';
const CALLBACK = 'http://app.test/callback';
const EVIL = 'http://evil.test';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');

const fake = Bun.serve({
  port: 0,
  fetch(req) {
    const { pathname, search } = new URL(req.url);
    if (pathname === '/serviceValidate')
      return new Response('<cas:user>abc123</cas:user>');

    const assertion = req.headers.get('authorization')!.replace('Bearer ', '');
    const claims = verifyAssertion(publicKey, assertion, {
      aud: 'coursetable',
      path: pathname + search,
    });
    return Response.json(claims, { status: claims ? 200 : 401 });
  },
});
afterAll(() => fake.stop(true));

function testApp(name: string) {
  return {
    name,
    keyHash: hashSecret(name),
    redirectUri: CALLBACK,
    endpoints: ['coursetable/friends', 'coursetable/worksheet'],
  };
}

const tether = createTether({
  publicUrl: TETHER,
  casUrl: fake.url.origin,
  signingKey: privateKey
    .export({ format: 'der', type: 'pkcs8' })
    .toString('base64'),
  dbPath: ':memory:',
  registry: {
    providers: { coursetable: fake.url.origin },
    endpoints,
    apps: { yalies: testApp('yalies'), other: testApp('other') },
  },
});

const send = (path: string, init?: RequestInit) =>
  tether(new Request(TETHER + path, init));

const consentForm = {
  app: 'yalies',
  redirect_uri: CALLBACK,
  scope: 'coursetable/friends coursetable/worksheet',
  state: 'xyz',
  decision: 'allow',
};

async function signIn() {
  const res = await send('/login/callback?ticket=any');
  return res.headers.get('set-cookie')!.split(';')[0]!;
}

function submit(path: string, cookie: string, fields: object, origin = TETHER) {
  return send(path, {
    method: 'POST',
    headers: { cookie, origin },
    body: new URLSearchParams({ ...fields }).toString(),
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

async function connectYalies() {
  const { cookie, code } = await allowYalies();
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

  expect((await read('coursetable/friends', token, 'other')).status).toBe(401);
});

test('a token keeps working until it is revoked', async () => {
  const { token } = await connectYalies();
  setSystemTime(new Date(Date.now() + 2 * 365 * 24 * 60 * 60 * 1000));
  try {
    expect((await read('coursetable/friends', token)).status).toBe(200);
  } finally {
    setSystemTime();
  }
});

test('removing an app stops its token working', async () => {
  const { cookie, token } = await connectYalies();
  await submit('/grants/revoke', cookie, { app: 'yalies' });

  expect((await read('coursetable/friends', token)).status).toBe(401);
});

test('a code only works once, for the app it was made for', async () => {
  const { code } = await allowYalies();

  expect((await exchange(code, 'other')).status).toBe(400);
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
    expect((await send(`/login/callback?${query}`)).status).toBe(400);
  }
});
