import { SQL } from 'bun';

// Applied in order, once each, when an instance starts. A failure stops that instance,
// so the previous release keeps serving. The old release runs alongside the new one
// during a deploy: only append entries, and only make changes it can live with.
const migrations = [
  `CREATE TABLE preferences(
     net_id TEXT PRIMARY KEY, selections TEXT NOT NULL, version INTEGER NOT NULL);
   CREATE TABLE grants(
     app TEXT NOT NULL, net_id TEXT NOT NULL, scopes TEXT NOT NULL,
     token_hash TEXT NOT NULL UNIQUE, PRIMARY KEY(app, net_id));
   CREATE TABLE deliveries(
     id INTEGER GENERATED ALWAYS AS IDENTITY (START WITH 1001) PRIMARY KEY,
     app TEXT NOT NULL, net_id TEXT NOT NULL, UNIQUE(app, net_id));
   CREATE INDEX delivery_page ON deliveries(app, id);
   CREATE TABLE codes(
     hash TEXT PRIMARY KEY, app TEXT NOT NULL, net_id TEXT NOT NULL,
     scopes TEXT NOT NULL, expires BIGINT NOT NULL);
   CREATE INDEX codes_user ON codes(net_id, app);
   CREATE INDEX codes_expiry ON codes(expires);
   CREATE TABLE sessions(
     hash TEXT PRIMARY KEY, net_id TEXT NOT NULL, expires BIGINT NOT NULL);
   CREATE INDEX sessions_expiry ON sessions(expires);
   CREATE TABLE logins(
     hash TEXT PRIMARY KEY, state TEXT NOT NULL, verifier TEXT NOT NULL,
     destination TEXT NOT NULL, expires BIGINT NOT NULL);
   CREATE INDEX logins_expiry ON logins(expires);`,
];

export async function openDatabase(url: string) {
  const sql = new SQL(url, { max: 5, connectionTimeout: 10 });
  await sql.begin(async (tx) => {
    await lock.migrations(tx);
    await tx`CREATE TABLE IF NOT EXISTS migrations(
      id INTEGER PRIMARY KEY, applied TIMESTAMPTZ NOT NULL DEFAULT now())`;
    const applied = await tx`SELECT id FROM migrations`;
    for (let id = applied.length; id < migrations.length; id++) {
      await tx.unsafe(migrations[id]!);
      await tx`INSERT INTO migrations(id) VALUES(${id})`;
    }
  });
  return sql;
}

// Held until the transaction ends. Take student before deliveries, never the reverse.
export const lock = {
  migrations: (tx: SQL) => tx`SELECT pg_advisory_xact_lock(1, 0)`,
  student: (tx: SQL, netId: string) =>
    tx`SELECT pg_advisory_xact_lock(2, hashtext(${netId}))`,
  // Consumers page by ID, so IDs must become visible in the order they are assigned.
  deliveries: (tx: SQL) => tx`SELECT pg_advisory_xact_lock(3, 0)`,
};
