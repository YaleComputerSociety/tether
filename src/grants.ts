import { allowed, catalog, products, type Registry } from './registry.ts';
import { createHash, randomBytes } from 'node:crypto';
import { Database } from 'bun:sqlite';

export const random = () => randomBytes(32).toString('base64url');
export const newSecret = (prefix: string) => prefix + '_' + random();
export const hashSecret = (value: string) =>
  createHash('sha256').update(value).digest('hex');

interface Row {
  appId: string;
  netId: string;
  scope: string;
}
export interface Selection {
  id: string;
  enabled: boolean;
  scopes: string[];
}
export function openDatabase(path: string) {
  const db = new Database(path, { create: true, strict: true });
  db.run('PRAGMA journal_mode = WAL');
  return db;
}

export function openGrants(
  db: Database,
  registry: Registry,
  invalidate: (app: string, user: string, removed: string[]) => void = () => {},
) {
  db.exec(`CREATE TABLE IF NOT EXISTS grants (
    appId TEXT NOT NULL,
    netId TEXT NOT NULL,
    scope TEXT NOT NULL,
    hash TEXT NOT NULL UNIQUE,
    redeemed INTEGER NOT NULL,
    expiresAt INTEGER NOT NULL,
    PRIMARY KEY (appId, netId)
  );
  CREATE TABLE IF NOT EXISTS decisions(netId TEXT,appId TEXT,version INTEGER NOT NULL,PRIMARY KEY(netId,appId));
  CREATE TABLE IF NOT EXISTS codes(hash TEXT PRIMARY KEY,appId TEXT,netId TEXT,scope TEXT,expires INTEGER);
  CREATE INDEX IF NOT EXISTS codes_expiry ON codes(expires);
  CREATE INDEX IF NOT EXISTS codes_user ON codes(netId,appId);
  CREATE TABLE IF NOT EXISTS preferences(netId TEXT PRIMARY KEY, selections TEXT NOT NULL, version INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS deliveries(id INTEGER PRIMARY KEY AUTOINCREMENT,appId TEXT,netId TEXT,UNIQUE(appId,netId));
  CREATE INDEX IF NOT EXISTS delivery_page ON deliveries(appId,id);
  INSERT OR IGNORE INTO decisions SELECT netId,appId,1 FROM grants WHERE NOT EXISTS (SELECT 1 FROM preferences WHERE preferences.netId=grants.netId);`);
  function preferences(user: string) {
    const row = db
      .query<{ selections: string; version: number }, [string]>(
        'SELECT selections,version FROM preferences WHERE netId=?',
      )
      .get(user);
    const legacy =
      !row &&
      !!db.query('SELECT 1 FROM decisions WHERE netId=? LIMIT 1').get(user);
    return {
      version: row?.version ?? 0,
      legacy,
      selections: row
        ? (JSON.parse(row.selections) as Selection[])
        : ([] as Selection[]),
    };
  }
  function permitted(app: string, scope: string, choices: Selection[]) {
    const provider = scope.split('/')[0]!;
    return (
      provider !== app &&
      allowed(registry, app, scope) &&
      registry.endpoints[scope]!.user &&
      choices.some((p) => p.id === app && p.enabled) &&
      choices.some(
        (p) =>
          p.id === provider &&
          p.enabled &&
          (p.scopes.includes(scope) ||
            ((registry.products ?? products)[provider]?.grouped &&
              p.scopes.includes('all'))),
      )
    );
  }
  // The derived snapshot also caps permissions when a developer adds an allowlist edge.
  function resolve(row: Row | null) {
    if (!row) return null;
    const { selections } = preferences(row.netId);
    const scopes = row.scope
      .split(' ')
      .filter((s) => permitted(row.appId, s, selections));
    return scopes.length
      ? { appId: row.appId, netId: row.netId, scopes }
      : null;
  }
  function current(app: string, user: string) {
    return resolve(
      db
        .query<Row, [string, string, number]>(
          'SELECT appId,netId,scope FROM grants WHERE appId=? AND netId=? AND redeemed=1 AND expiresAt>?',
        )
        .get(app, user, Date.now()),
    );
  }
  const update = db.transaction((user: string, choices: Selection[]) => {
    const { items, routes } = catalog(registry);
    if (
      !Array.isArray(choices) ||
      choices.length !== items.length ||
      !items.every((item) => {
        const p = choices.find((c) => c?.id === item.id);
        return (
          p &&
          typeof p.enabled === 'boolean' &&
          Array.isArray(p.scopes) &&
          (!p.scopes.length || p.enabled) &&
          new Set(p.scopes).size === p.scopes.length &&
          p.scopes.every((s: string) =>
            item.endpoints.some((e) => e.scope === s),
          )
        );
      })
    )
      return false;
    const clean = choices.map(({ id, enabled, scopes }) => ({
      id,
      enabled,
      scopes,
    }));
    const old = preferences(user);
    db.query(
      'INSERT INTO preferences VALUES(?,?,1) ON CONFLICT(netId) DO UPDATE SET selections=excluded.selections,version=version+1',
    ).run(user, JSON.stringify(clean));

    const prior = db
      .query<Row, [string]>(
        'SELECT appId,netId,scope FROM grants WHERE netId=?',
      )
      .all(user);
    for (const app of new Set([
      ...Object.keys(routes),
      ...prior.map((r) => r.appId),
    ])) {
      const scopes = (routes[app] ?? [])
        .filter((s) => permitted(app, s, clean))
        .sort();
      const previous = prior.find((r) => r.appId === app);
      if (!previous && !scopes.length) continue;
      const scope = scopes.join(' ');
      if (old.version && previous?.scope === scope && scopes.length) continue;
      db.query('DELETE FROM codes WHERE netId=? AND appId=?').run(user, app);
      const removed = previous?.scope
        .split(' ')
        .filter((s) => !scopes.includes(s));
      if (removed?.length) invalidate(app, user, removed);
      if (!scopes.length) {
        db.query('DELETE FROM grants WHERE appId=? AND netId=?').run(app, user);
        db.query('DELETE FROM deliveries WHERE appId=? AND netId=?').run(
          app,
          user,
        );
      } else if (old.version && previous) {
        db.query('UPDATE grants SET scope=? WHERE appId=? AND netId=?').run(
          scope,
          app,
          user,
        );
      } else {
        // Do not carry directional credentials into an ecosystem approval.
        db.query('INSERT OR REPLACE INTO grants VALUES(?,?,?,?,1,?)').run(
          app,
          user,
          scope,
          hashSecret(random()),
          Number.MAX_SAFE_INTEGER,
        );
        db.query(
          'INSERT OR REPLACE INTO deliveries(appId,netId) VALUES(?,?)',
        ).run(app, user);
      }
    }
    return true;
  });
  function issue(app: string, user: string, scopes: string[]) {
    const code = newSecret('code');
    db.query('DELETE FROM codes WHERE expires<=?').run(Date.now());
    db.query('INSERT INTO codes VALUES(?,?,?,?,?)').run(
      hashSecret(code),
      app,
      user,
      scopes.join(' '),
      Date.now() + 60000,
    );
    return code;
  }

  return {
    preferences,
    current,
    update,
    issue,
    // No subject selector. Each backend consumes only its approved delivery stream.
    deliveries: db.transaction((app: string, after: number) => {
      const rows = db
        .query<{ id: number; netId: string }, [string, number]>(
          'SELECT id,netId FROM deliveries WHERE appId=? AND id>? ORDER BY id LIMIT 20',
        )
        .all(app, after);
      const codes = rows.flatMap(({ id, netId }) => {
        const grant = current(app, netId);
        return grant ? [{ id, code: issue(app, netId, grant.scopes) }] : [];
      });
      return {
        codes,
        next: rows.at(-1)?.id ?? after,
        more: rows.length === 20,
      };
    }),
    redeem: db.transaction((app: string, code: string) => {
      const row = db
        .query<Row, [string, string, number]>(
          'DELETE FROM codes WHERE hash=? AND appId=? AND expires>? RETURNING appId,netId,scope',
        )
        .get(hashSecret(code), app, Date.now());
      if (!row) return null;
      const grant = current(app, row.netId);
      const scopes = row.scope.split(' ');
      if (!grant || !scopes.every((s) => grant.scopes.includes(s))) return null;
      const token = newSecret('user');
      db.query('UPDATE grants SET hash=? WHERE appId=? AND netId=?').run(
        hashSecret(token),
        app,
        row.netId,
      );
      return { token, netId: row.netId, scopes };
    }),
    find(app: string, token: string) {
      return resolve(
        db
          .query<Row, [string, string, number]>(
            'SELECT appId,netId,scope FROM grants WHERE appId=? AND hash=? AND redeemed=1 AND expiresAt>?',
          )
          .get(app, hashSecret(token), Date.now()),
      );
    },
  };
}
export type Grants = ReturnType<typeof openGrants>;
