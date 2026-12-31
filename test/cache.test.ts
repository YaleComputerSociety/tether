import { test, expect } from 'bun:test';
import { createCache } from '../src/cache.ts';
test('cache expiry, capacity, consumer isolation and opt out', async () => {
  const cache = createCache(2);
  let loads = 0;
  const read = (app: string, ttl = 60) =>
    cache.read(app, undefined, 'test/service', '/public', async () => ({
      body: ++loads,
      status: 200,
      ttl,
    }));
  await read('a', 0.01);
  await read('a');
  await read('b');
  expect(loads).toBe(2);
  await Bun.sleep(25);
  await read('a');
  expect(loads).toBe(3);
  await read('c');
  await read('b');
  expect(loads).toBe(5);
  await read('d', 0);
  await read('d', 0);
  expect(loads).toBe(7);
});

test('revocation follows pending requests even after eviction and leaves other subjects alone', async () => {
  const cache = createCache(1);
  const watch = cache.watch('a', 'user1', 'p/data');
  const other = cache.watch('a', 'user2', 'p/data');
  const read = (user: string) =>
    cache.read('a', user, 'p/data', '/data', async () => ({
      status: 200,
      body: user,
      ttl: 60,
    }));
  await read('user1');
  await read('user2');
  cache.invalidate('a', 'user1', ['p/data']);
  expect(watch.revoked()).toBeTrue();
  expect(other.revoked()).toBeFalse();
  watch.close();
  other.close();
});
