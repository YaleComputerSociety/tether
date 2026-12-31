import { expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { demoRegistry, sampleProvider } from '../examples/ecosystem.ts';
import { catalog, products } from '../src/registry.ts';
import { signAssertion } from '../sdk/assertion.ts';
import { openDatabase } from '../src/database.ts';
import { openGrants } from '../src/grants.ts';
import { temporaryDatabase } from './postgres.ts';
import { accountHeader } from '../src/account.ts';

test('eight products, six grouped choices and three signed demo providers', () => {
  const origins = {
    yalies: 'http://localhost:4002',
    coursetable: 'http://localhost:4003',
    yaleclubs: 'http://localhost:4004',
  };
  const reg = demoRegistry(origins, {
    yalies: 'one',
    coursetable: 'two',
    yaleclubs: 'three',
  });
  const { items, routes } = catalog(reg);
  expect(items).toHaveLength(8);
  for (const item of items) {
    if (['yalies', 'coursetable'].includes(item.id))
      expect(item.endpoints).toHaveLength(3);
    else
      expect(item.endpoints).toEqual([
        { scope: 'all', description: 'All eligible permissions' },
      ]);
  }
  expect(products.yaleclubs!.available).toBeFalse();
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  for (const item of items) {
    for (const scope of Object.keys(reg.endpoints).filter((s) =>
      s.startsWith(item.id + '/'),
    )) {
      const consumers = Object.keys(routes).filter((app) =>
        routes[app]!.includes(scope),
      );
      expect(consumers).toHaveLength(2);
      expect(consumers).not.toContain(item.id);
      if (item.id === 'coursetable') continue;
      const handler = sampleProvider(item.id, publicKey, 'abc123');
      const path = reg.endpoints[scope]!.path;
      const url = reg.providers[item.id] + path;
      expect(handler(new Request(url)).status).toBe(401);
      for (const sub of ['abc123', 'other123']) {
        const assertion = signAssertion(privateKey, {
          aud: item.id,
          path,
          sub,
          app: consumers[0]!,
        });
        const res = handler(
          new Request(url, {
            headers: { authorization: 'Bearer ' + assertion },
          }),
        );
        expect(res.status).toBe(sub === 'abc123' ? 200 : 401);
      }
    }
  }
});

test('all is stored per product and grants only eligible routes until the next save', async () => {
  const db = await openDatabase(await temporaryDatabase());
  const reg = demoRegistry(
    {
      yalies: 'https://example.org',
      coursetable: 'https://example.org',
      yaleclubs: 'https://example.org',
    },
    { yalies: 'one', coursetable: 'two', yaleclubs: 'three' },
  );
  const choices = catalog(reg).items.map((p) => ({
    id: p.id,
    enabled: true,
    scopes: p.endpoints.map((e) => e.scope),
  }));
  const grants = openGrants(db, reg);
  expect(await grants.update('abc123', choices)).toBe('saved');
  expect(
    (await grants.preferences('abc123')).selections.find(
      (p) => p.id === 'yaleclubs',
    )?.scopes,
  ).toEqual(['all']);
  expect((await grants.current('yalies', 'abc123'))?.scopes).toContain(
    'yaleclubs/following',
  );
  expect((await grants.current('coursetable', 'abc123'))?.scopes).toContain(
    'yaleclubs/leaderships',
  );
  expect(await grants.current('majoraudit', 'abc123')).toBeNull();
  reg.endpoints['yaleclubs/new'] = {
    path: '/new',
    user: true,
    description: 'New',
  };
  reg.apps.yalies!.endpoints.push('yaleclubs/new');
  expect((await grants.current('yalies', 'abc123'))?.scopes).not.toContain(
    'yaleclubs/new',
  );
  choices.find((p) => p.id === 'yaleclubs')!.scopes = [];
  await grants.update('abc123', choices);
  for (const app of ['yalies', 'coursetable'])
    expect(
      (await grants.current(app, 'abc123'))?.scopes.some((s) =>
        s.startsWith('yaleclubs/'),
      ),
    ).toBeFalse();
  expect((await grants.current('yaleclubs', 'abc123'))?.scopes).toContain(
    'coursetable/friends',
  );
  await db.close();
});

test('Yalemoji key stays on the lookup request and mismatched subjects are rejected', async () => {
  const { privateKey } = generateKeyPairSync('ed25519');
  const asset =
    'https://storage.googleapis.com/example/avatars/opaque/1/avatar.png';
  const background = asset.replace('avatar.png', 'background.svg');
  let backgroundUrl = background;
  let subject = 'abc123';
  const request = async (url: string, init: RequestInit) => {
    if (url === asset) {
      expect(init.headers).toBeUndefined();
      return new Response('sample', {
        headers: { 'content-type': 'image/png' },
      });
    }
    if (url === background) {
      expect(init.headers).toBeUndefined();
      return new Response('backdrop', {
        headers: { 'content-type': 'image/svg+xml' },
      });
    }
    expect(url).toBe('https://www.yalemoji.com/api/v1/users/abc123');
    expect(init.headers).toEqual({ authorization: 'Bearer test' });
    return Response.json({
      netid: subject,
      avatar: { png_url: asset, background_url: backgroundUrl },
    });
  };
  const header = accountHeader(
    'https://example.org',
    privateKey,
    'test',
    request as typeof fetch,
  );
  expect(await (await header.avatar('abc123'))?.text()).toBe('sample');
  const backdrop = await header.background('abc123');
  expect(await backdrop?.text()).toBe('backdrop');
  expect(backdrop?.headers.get('content-type')).toBe('image/svg+xml');
  backgroundUrl = 'https://example.org/avatars/opaque/1/background.svg';
  expect(await header.background('abc123')).toBeNull();
  backgroundUrl = background;
  subject = 'xyz123';
  expect(await header.avatar('abc123')).toBeNull();
  expect(await header.background('abc123')).toBeNull();
});
