import { SQL } from 'bun';
import { afterAll, beforeEach, expect, test } from 'bun:test';
import { auth } from '../src/auth.ts';
import * as config from '../src/config.ts';
import { openDatabase } from '../src/database.ts';
import { openGrants, random, type Grants } from '../src/grants.ts';
import { allowed, catalog, type Registry } from '../src/registry.ts';
import { temporaryDatabase } from './postgres.ts';

const registry: Registry = {
  products: {},
  providers: { p: 'https://example.org' },
  apps: { a: { name: 'A', endpoints: ['p/data'], keyHash: '' } },
  endpoints: { 'p/data': { path: '/data', description: 'Data', user: true } },
};
const choices = [
  { id: 'a', enabled: true, scopes: [] },
  { id: 'p', enabled: true, scopes: ['p/data'] },
];
const off = choices.map((p) => ({ ...p, enabled: false, scopes: [] }));

const url = await temporaryDatabase();
const db = await openDatabase(url);
const grants = openGrants(db, registry);
afterAll(() => db.close());
beforeEach(async () => {
  await db`TRUNCATE preferences, grants, deliveries, codes, sessions, logins`;
});
const redeemAll = async (g: Grants, app = 'a', after = 0) => {
  const { codes } = await g.deliveries(app, after);
  return Promise.all(
    codes.map(async ({ id, code }) => ({
      id,
      ...(await g.redeem(app, code))!,
    })),
  );
};

test('instances starting together migrate once and share every credential', async () => {
  const fresh = await temporaryDatabase();
  const instances = await Promise.all([1, 2, 3].map(() => openDatabase(fresh)));
  const [one, two] = instances.map((sql) => openGrants(sql, registry));
  expect(await one!.update('abc123', choices)).toBe('saved');
  const [grant] = await redeemAll(two!);
  expect((await one!.find('a', grant!.token))?.scopes).toEqual(['p/data']);
  await two!.update('abc123', off);
  expect(await one!.find('a', grant!.token)).toBeNull();
  await Promise.all(instances.map((sql) => sql.close()));
});
test('an older release still starts after a newer one has migrated', async () => {
  const fresh = await temporaryDatabase();
  const newer = await openDatabase(fresh);
  await newer`INSERT INTO migrations(id) VALUES(999)`;
  await (await openDatabase(fresh)).close();
  await newer.close();
});
test('a new registry edge waits for confirmation and revocation cancels pending codes', async () => {
  await grants.update('abc123', choices);
  const { token } = (await redeemAll(grants))[0]!;
  const expanded = openGrants(db, {
    ...registry,
    apps: { a: { ...registry.apps.a!, endpoints: ['p/data', 'p/new'] } },
    endpoints: {
      ...registry.endpoints,
      'p/new': { path: '/new', description: 'New', user: true },
    },
  });
  expect((await expanded.find('a', token))?.scopes).toEqual(['p/data']);
  const pending = (await expanded.deliveries('a', 0)).codes[0]!.code;
  await expanded.update('abc123', off);
  expect(await expanded.redeem('a', pending)).toBeNull();
  expect(await grants.find('a', token)).toBeNull();
  expect((await grants.deliveries('a', 0)).codes).toEqual([]);
});
test('production transaction cookies are host-only and secure', async () => {
  const sessions = auth(db, { ...config, clientSecret: random() });
  const cookie = (await sessions.start('/')).headers.get('set-cookie')!;
  expect(cookie).toStartWith('__Host-tether_login=');
  expect(cookie).toContain('HttpOnly; SameSite=Lax; Max-Age=660; Secure');
  expect(cookie).not.toContain('Domain');
});
test('delivery cursor paginates, revocation cancels pending codes and reapproval gets a fresh ID', async () => {
  for (let i = 0; i < 21; i++) await grants.update('u' + i, choices);
  const page = await grants.deliveries('a', 0);
  expect(page.codes.length).toBe(20);
  expect(page.more).toBeTrue();
  const last = await grants.deliveries('a', page.next);
  expect(last.codes).toHaveLength(1);
  expect(last.more).toBeFalse();
  expect((await grants.deliveries('different', 0)).codes).toEqual([]);
  await grants.update('u20', off);
  expect(await grants.redeem('a', last.codes[0]!.code)).toBeNull();
  await grants.update('u20', choices);
  const fresh = await redeemAll(grants, 'a', last.next);
  expect(fresh.map((g) => g.netId)).toEqual(['u20']);
});
test('a consumer polling during simultaneous saves never skips a student', async () => {
  // Hold back the first save after it has its ID. Without ordering, the second would
  // appear first and move the cursor past it.
  const other = new SQL(url, { max: 1 });
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let inserted!: () => void;
  const ready = new Promise<void>((resolve) => (inserted = resolve));
  const slow = other.begin(async (tx) => {
    const { lock } = await import('../src/database.ts');
    await lock.deliveries(tx);
    await tx`INSERT INTO deliveries(app, net_id) VALUES('a', 'slow')`;
    inserted();
    await held;
  });
  await ready;
  const fast = grants.update('fast', choices);
  await Bun.sleep(100);
  expect((await grants.deliveries('a', 0)).next).toBe(0);
  release();
  await Promise.all([slow, fast]);
  const rows = await db`SELECT net_id FROM deliveries ORDER BY id`;
  expect(rows.map((r: { net_id: string }) => r.net_id)).toEqual([
    'slow',
    'fast',
  ]);
  await other.close();

  const seen = new Set<string>();
  let cursor = 0;
  const students = Array.from({ length: 40 }, (_, i) => 'c' + i);
  const saves = Promise.all(students.map((u) => grants.update(u, choices)));
  let saving = true;
  void saves.then(() => (saving = false));
  for (let last = false; !last;) {
    last = !saving;
    let more = true;
    while (more) {
      const page = await grants.deliveries('a', cursor);
      for (const { code } of page.codes)
        seen.add((await grants.redeem('a', code))!.netId);
      cursor = page.next;
      more = page.more;
    }
  }
  for (const student of students) expect(seen).toContain(student);
});
test('one student saving, redeeming and revoking at once never deadlocks or leaks', async () => {
  await grants.update('abc123', choices);
  for (let i = 0; i < 15; i++) {
    const { codes } = await grants.deliveries('a', 0);
    const [first, second] = await Promise.all([
      codes[0] && grants.redeem('a', codes[0].code),
      codes[0] && grants.redeem('a', codes[0].code),
      grants.update('abc123', off),
    ]);
    expect([first, second].filter(Boolean).length).toBeLessThan(2);
    for (const grant of [first, second])
      if (grant) expect(await grants.find('a', grant.token)).toBeNull();
    await grants.update('abc123', choices);
  }
});
test('a new developer allowlist edge needs confirmation even if its provider scope was already selected', async () => {
  const reg: Registry = {
    ...registry,
    apps: {
      a: { ...registry.apps.a!, endpoints: ['p/data'] },
      b: { ...registry.apps.a!, endpoints: ['p/second'] },
    },
    endpoints: {
      ...registry.endpoints,
      'p/second': { path: '/second', user: true, description: 'Second' },
    },
  };
  const wider = openGrants(db, reg);
  const selected = [
    { id: 'a', enabled: true, scopes: [] },
    { id: 'b', enabled: true, scopes: [] },
    { id: 'p', enabled: true, scopes: ['p/data', 'p/second'] },
  ];
  await wider.update('u1', selected);
  const { token } = (await redeemAll(wider))[0]!;
  reg.apps.a!.endpoints.push('p/second');
  expect((await wider.find('a', token))?.scopes).toEqual(['p/data']);
  await wider.update('u1', selected);
  expect((await wider.find('a', token))?.scopes).toEqual([
    'p/data',
    'p/second',
  ]);
});
test('replay reissues current grants only, and one lost token can be recovered alone', async () => {
  for (const user of ['u1', 'u2', 'u3']) await grants.update(user, choices);
  const tokens = await redeemAll(grants);
  await grants.update('u3', off);

  // Listing alone changes nothing. Only redeeming rotates a token.
  const [target] = (await grants.deliveries('a', tokens[1]!.id - 1)).codes;
  expect(target!.id).toBe(tokens[1]!.id);
  expect(await grants.find('a', tokens[1]!.token)).not.toBeNull();
  const recovered = (await grants.redeem('a', target!.code))!;
  expect(recovered.netId).toBe('u2');
  expect(await grants.find('a', tokens[1]!.token)).toBeNull();
  expect(await grants.find('a', tokens[0]!.token)).not.toBeNull();

  const replay = await redeemAll(grants);
  expect(replay.map((r) => r.netId)).toEqual(['u1', 'u2']);
  expect(await grants.find('a', tokens[0]!.token)).toBeNull();
  expect(await grants.find('a', recovered.token)).toBeNull();
  for (const { token } of replay)
    expect(await grants.find('a', token)).not.toBeNull();
});
test('production config opens every CourseTable endpoint to Yalies', () => {
  const scopes = Object.keys(config.registry.endpoints).filter((s) =>
    s.startsWith('coursetable/'),
  );
  expect(scopes).toHaveLength(3);
  for (const scope of scopes)
    expect(allowed(config.registry, 'yalies', scope)).toBeTrue();
  expect(catalog(config.registry).routes.yalies).toEqual(scopes);
});
