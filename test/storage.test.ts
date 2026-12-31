import { test, expect } from 'bun:test';
import { openDatabase, openGrants } from '../src/grants.ts';
import { auth } from '../src/auth.ts';
import { hashSecret, random } from '../src/grants.ts';
import { endpoints } from '../src/registry.ts';
const registry = {
  products: {},
  providers: { p: 'https://example.org' },
  apps: {
    a: { name: 'A', endpoints: ['p/data'], keyHash: '', redirectUri: '' },
  },
  endpoints: { 'p/data': { path: '/data', description: 'Data', user: true } },
};
const choices = [
  { id: 'a', enabled: true, scopes: [] },
  { id: 'p', enabled: true, scopes: ['p/data'] },
];
test('persistent preferences, credentials, invalidation and confirmation of new registry edges', () => {
  const db = openDatabase(':memory:');
  const first = openGrants(db, registry);
  expect(first.update('abc123', choices)).toBeTrue();
  const code = first.deliveries('a', 0).codes[0]!.code;
  const token = first.redeem('a', code)!.token;
  const reopened = openGrants(db, registry);
  expect(reopened.find('a', token)?.scopes).toEqual(['p/data']);
  const expanded = openGrants(db, {
    ...registry,
    apps: {
      ...registry.apps,
      a: { ...registry.apps.a, endpoints: ['p/data', 'p/new'] },
    },
    endpoints: {
      ...registry.endpoints,
      'p/new': { path: '/new', description: 'New', user: true },
    },
  });
  expect(expanded.find('a', token)?.scopes).toEqual(['p/data']);
  const pending = expanded.deliveries('a', 0).codes[0]!.code;
  expanded.update(
    'abc123',
    choices.map((p) => ({ ...p, enabled: false, scopes: [] })),
  );
  expect(expanded.redeem('a', pending)).toBeNull();
  expect(reopened.find('a', token)).toBeNull();
  expect(reopened.deliveries('a', 0).codes).toEqual([]);
  db.close();
});
test('production transaction cookies are host-only and secure', () => {
  const db = openDatabase(':memory:');
  const sessions = auth(db, {
    publicUrl: 'https://tether.yalies.io',
    yaliesUrl: 'https://api.yalies.io',
    clientSecret: random(),
  });
  const cookie = sessions.start('/').headers.get('set-cookie')!;
  expect(cookie).toStartWith('__Host-tether_login=');
  expect(cookie).toContain('HttpOnly; SameSite=Lax; Max-Age=660; Secure');
  expect(cookie).not.toContain('Domain');
  db.close();
});
test('legacy directional grants cannot authorize or broaden until explicit universal confirmation', () => {
  const db = openDatabase(':memory:');
  openGrants(db, registry);
  db.query("INSERT INTO grants VALUES('a','abc123','p/data',?,1,?)").run(
    hashSecret('old'),
    Number.MAX_SAFE_INTEGER,
  );
  const grants = openGrants(db, registry);
  expect(grants.preferences('abc123').legacy).toBeTrue();
  expect(grants.find('a', 'old')).toBeNull();
  expect(grants.deliveries('a', 0).codes).toEqual([]);
  grants.update('abc123', choices);
  expect(grants.find('a', 'old')).toBeNull();
  expect(grants.deliveries('a', 0).codes).toHaveLength(1);
  db.close();
});
test('delivery cursor paginates, revocation cancels pending codes and reapproval gets a fresh ID', () => {
  const db = openDatabase(':memory:');
  const grants = openGrants(db, registry);
  for (let i = 0; i < 21; i++) grants.update('u' + i, choices);
  const page = grants.deliveries('a', 0);
  expect(page.codes.length).toBe(20);
  expect(page.more).toBeTrue();
  const last = grants.deliveries('a', page.next);
  expect(last.codes).toHaveLength(1);
  expect(last.more).toBeFalse();
  expect(grants.deliveries('different', 0).codes).toEqual([]);
  grants.update(
    'u20',
    choices.map((p) => ({ ...p, enabled: false, scopes: [] })),
  );
  expect(grants.redeem('a', last.codes[0]!.code)).toBeNull();
  grants.update('u20', choices);
  const fresh = grants.deliveries('a', last.next);
  expect(grants.redeem('a', fresh.codes[0]!.code)?.netId).toBe('u20');
  db.close();
});
test('a new developer allowlist edge needs confirmation even if its provider scope was already selected', () => {
  const db = openDatabase(':memory:');
  const reg = {
    ...registry,
    apps: {
      a: { ...registry.apps.a, endpoints: ['p/data'] },
      b: { ...registry.apps.a, endpoints: ['p/second'] },
    },
    endpoints: {
      ...registry.endpoints,
      'p/second': { path: '/second', user: true, description: 'Second' },
    },
  };
  const grants = openGrants(db, reg);
  const selected = [
    { id: 'a', enabled: true, scopes: [] },
    { id: 'b', enabled: true, scopes: [] },
    { id: 'p', enabled: true, scopes: ['p/data', 'p/second'] },
  ];
  expect(grants.deliveries('a', 0).codes).toEqual([]);
  grants.update('u1', selected);
  const token = grants.redeem(
    'a',
    grants.deliveries('a', 0).codes[0]!.code,
  )!.token;
  reg.apps.a.endpoints.push('p/second');
  expect(grants.find('a', token)?.scopes).toEqual(['p/data']);
  grants.update('u1', selected);
  expect(grants.find('a', token)?.scopes).toEqual(['p/data', 'p/second']);
  reg.apps.a.endpoints.pop();
  expect(grants.find('a', token)?.scopes).toEqual(['p/data']);
  db.close();
});
test('replay reissues current grants only, and one lost token can be recovered alone', () => {
  const db = openDatabase(':memory:');
  const grants = openGrants(db, registry);
  for (const user of ['u1', 'u2', 'u3']) grants.update(user, choices);
  const tokens = grants
    .deliveries('a', 0)
    .codes.map(({ id, code }) => ({ id, ...grants.redeem('a', code)! }));
  const off = choices.map((p) => ({ ...p, enabled: false, scopes: [] }));
  grants.update('u3', off);

  // Listing alone changes nothing. Only redeeming rotates a token.
  const [target] = grants.deliveries('a', tokens[1]!.id - 1).codes;
  expect(target!.id).toBe(tokens[1]!.id);
  expect(grants.find('a', tokens[1]!.token)).not.toBeNull();
  const recovered = grants.redeem('a', target!.code)!;
  expect(recovered.netId).toBe('u2');
  expect(grants.find('a', tokens[1]!.token)).toBeNull();
  expect(grants.find('a', tokens[0]!.token)).not.toBeNull();

  const replay = grants
    .deliveries('a', 0)
    .codes.map(({ code }) => grants.redeem('a', code)!);
  expect(replay.map((r) => r.netId)).toEqual(['u1', 'u2']);
  expect(grants.find('a', tokens[0]!.token)).toBeNull();
  expect(grants.find('a', recovered.token)).toBeNull();
  for (const { token } of replay)
    expect(grants.find('a', token)).not.toBeNull();
  db.close();
});
test('choices saved before an endpoint is enabled need another save', () => {
  const db = openDatabase(':memory:');
  const reg = structuredClone(registry);
  // As in production, the provider and its scope are listed before any route is live.
  reg.apps.a.endpoints = [];
  const grants = openGrants(db, { ...reg, products: undefined });
  const save = () =>
    grants.update(
      'u1',
      [
        ['yalies', []],
        ['coursetable', ['coursetable/friends']],
        ['yaleclubs', []],
        ['yalemeals', []],
        ['ymeets', []],
        ['ylabs', []],
        ['yaleims', []],
        ['majoraudit', []],
      ].map(([id, scopes]) => ({
        id: id as string,
        enabled: true,
        scopes: scopes as string[],
      })),
    );
  const live = {
    providers: { coursetable: 'https://example.org' },
    apps: {
      yalies: {
        name: 'Yalies',
        keyHash: '',
        endpoints: ['coursetable/friends'],
      },
    },
    endpoints,
  };
  expect(save()).toBeTrue();
  const enabled = openGrants(db, live);
  expect(enabled.deliveries('yalies', 0).codes).toEqual([]);
  enabled.update('u1', enabled.preferences('u1').selections);
  expect(enabled.deliveries('yalies', 0).codes).toHaveLength(1);
  db.close();
});
