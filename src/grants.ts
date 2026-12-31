import type { SQL } from 'bun';
import { createHash, randomBytes } from 'node:crypto';
import { lock } from './database.ts';
import { allowed, catalog, products, type Registry } from './registry.ts';

export const random = () => randomBytes(32).toString('base64url');
export const newSecret = (prefix: string) => prefix + '_' + random();
export const hashSecret = (value: string) =>
  createHash('sha256').update(value).digest('hex');

export interface Selection {
  id: string;
  enabled: boolean;
  scopes: string[];
}
// Each scope maps to the preference version that granted it. Revoking and restoring
// a scope changes its number, so a read that spans both can tell.
type Granted = Record<string, number>;
interface Row {
  app: string;
  netId: string;
  granted: string;
  selections: string;
}

export function openGrants(sql: SQL, registry: Registry) {
  async function preferences(user: string, db = sql) {
    const [row] = await db<
      { selections: string; version: number }[]
    >`SELECT selections, version FROM preferences WHERE net_id = ${user}`;
    return {
      version: row?.version ?? 0,
      selections: row ? (JSON.parse(row.selections) as Selection[]) : [],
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
  // The saved snapshot also caps permissions when a developer adds an allowlist edge.
  function resolve(row?: Row) {
    if (!row?.granted) return null;
    const granted = JSON.parse(row.granted) as Granted;
    const choices = JSON.parse(row.selections) as Selection[];
    const scopes = Object.keys(granted).filter((s) =>
      permitted(row.app, s, choices),
    );
    return scopes.length
      ? { appId: row.app, netId: row.netId, scopes, granted }
      : null;
  }
  async function current(app: string, user: string, db = sql) {
    const [row] = await db<
      Row[]
    >`SELECT g.app, g.net_id AS "netId", g.scopes AS granted, p.selections
      FROM grants g JOIN preferences p ON p.net_id = g.net_id
      WHERE g.app = ${app} AND g.net_id = ${user}`;
    return resolve(row);
  }
  function valid(choices: Selection[]) {
    const { items } = catalog(registry);
    return (
      Array.isArray(choices) &&
      choices.length === items.length &&
      items.every((item) => {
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
    );
  }
  // Pass the version the student was shown to reject a save made from a stale page.
  async function update(user: string, choices: Selection[], shown?: number) {
    if (!valid(choices)) return 'invalid';
    const { routes } = catalog(registry);
    const clean = choices.map(({ id, enabled, scopes }) => ({
      id,
      enabled,
      scopes,
    }));
    return sql.begin(async (tx) => {
      await lock.student(tx, user);
      const old = await preferences(user, tx);
      if (shown !== undefined && shown !== old.version) return 'stale';
      const version = old.version + 1;
      const selections = JSON.stringify(clean);
      await tx`INSERT INTO preferences(net_id, selections, version)
        VALUES(${user}, ${selections}, ${version})
        ON CONFLICT(net_id) DO UPDATE SET selections = EXCLUDED.selections, version = EXCLUDED.version`;

      const rows = await tx<
        { app: string; scopes: string }[]
      >`SELECT app, scopes FROM grants WHERE net_id = ${user}`;
      const prior = new Map(
        rows.map((r) => [r.app, JSON.parse(r.scopes) as Granted]),
      );
      for (const app of new Set([...Object.keys(routes), ...prior.keys()])) {
        const before = prior.get(app);
        const scopes = (routes[app] ?? [])
          .filter((s) => permitted(app, s, clean))
          .sort();
        const granted = JSON.stringify(
          Object.fromEntries(scopes.map((s) => [s, before?.[s] ?? version])),
        );
        if (scopes.length && granted === JSON.stringify(before)) continue;
        if (!before && !scopes.length) continue;
        await tx`DELETE FROM codes WHERE net_id = ${user} AND app = ${app}`;
        if (!scopes.length) {
          await tx`DELETE FROM grants WHERE app = ${app} AND net_id = ${user}`;
          await tx`DELETE FROM deliveries WHERE app = ${app} AND net_id = ${user}`;
        } else if (before) {
          await tx`UPDATE grants SET scopes = ${granted} WHERE app = ${app} AND net_id = ${user}`;
        } else {
          await tx`INSERT INTO grants(app, net_id, scopes, token_hash)
            VALUES(${app}, ${user}, ${granted}, ${hashSecret(random())})`;
          await lock.deliveries(tx);
          await tx`INSERT INTO deliveries(app, net_id) VALUES(${app}, ${user})`;
        }
      }
      return 'saved';
    });
  }
  async function issue(app: string, user: string, scopes: string[], db = sql) {
    const code = newSecret('code');
    await db`INSERT INTO codes(hash, app, net_id, scopes, expires)
      VALUES(${hashSecret(code)}, ${app}, ${user}, ${scopes.join(' ')}, ${Date.now() + 60000})`;
    return code;
  }

  return {
    preferences,
    current,
    update,
    issue,
    // No subject selector. Each backend consumes only its approved delivery stream.
    deliveries: (app: string, after: number) =>
      sql.begin(async (tx) => {
        await tx`DELETE FROM codes WHERE expires <= ${Date.now()}`;
        const rows = await tx<
          (Row & { id: number })[]
        >`SELECT d.id, d.app, d.net_id AS "netId", g.scopes AS granted, p.selections
          FROM deliveries d
          LEFT JOIN grants g ON g.app = d.app AND g.net_id = d.net_id
          LEFT JOIN preferences p ON p.net_id = d.net_id
          WHERE d.app = ${app} AND d.id > ${after} ORDER BY d.id LIMIT 20`;
        const codes = [];
        for (const row of rows) {
          const grant = resolve(row);
          if (grant)
            codes.push({
              id: row.id,
              code: await issue(app, row.netId, grant.scopes, tx),
            });
        }
        return {
          codes,
          next: rows.at(-1)?.id ?? after,
          more: rows.length === 20,
        };
      }),
    async redeem(app: string, code: string) {
      const hash = hashSecret(code);
      const [owner] = await sql<
        { netId: string }[]
      >`SELECT net_id AS "netId" FROM codes WHERE hash = ${hash}`;
      if (!owner) return null;
      return sql.begin(async (tx) => {
        await lock.student(tx, owner.netId);
        const [row] = await tx<
          { scopes: string }[]
        >`DELETE FROM codes WHERE hash = ${hash} AND app = ${app} AND expires > ${Date.now()} RETURNING scopes`;
        const grant = row && (await current(app, owner.netId, tx));
        const scopes = row?.scopes.split(' ') ?? [];
        if (!grant || !scopes.every((s) => grant.scopes.includes(s)))
          return null;
        const token = newSecret('user');
        await tx`UPDATE grants SET token_hash = ${hashSecret(token)}
          WHERE app = ${app} AND net_id = ${owner.netId}`;
        return { token, netId: owner.netId, scopes };
      });
    },
    async find(app: string, token: string) {
      const [row] = await sql<
        Row[]
      >`SELECT g.app, g.net_id AS "netId", g.scopes AS granted, p.selections
        FROM grants g JOIN preferences p ON p.net_id = g.net_id
        WHERE g.app = ${app} AND g.token_hash = ${hashSecret(token)}`;
      return resolve(row);
    },
  };
}
export type Grants = ReturnType<typeof openGrants>;
