import { createHash, randomBytes } from 'node:crypto';
import { Database } from 'bun:sqlite';

const CODE_MS = 60 * 1000;
const TOKEN_MS = 180 * 24 * 60 * 60 * 1000;

export const newSecret = (prefix: string): string =>
  `${prefix}_${randomBytes(32).toString('base64url')}`;

export const hashSecret = (secret: string): string =>
  createHash('sha256').update(secret).digest('hex');

interface Row {
  appId: string;
  netId: string;
  scope: string;
}

const toGrant = ({ scope, ...row }: Row) => ({
  ...row,
  scopes: scope.split(' '),
});

export function openGrants(path: string) {
  const db = new Database(path, { create: true, strict: true });
  db.run('PRAGMA journal_mode = WAL');
  db.run(`CREATE TABLE IF NOT EXISTS grants (
    appId TEXT NOT NULL,
    netId TEXT NOT NULL,
    scope TEXT NOT NULL,
    hash TEXT NOT NULL UNIQUE,
    redeemed INTEGER NOT NULL,
    expiresAt INTEGER NOT NULL,
    PRIMARY KEY (appId, netId)
  )`);

  return {
    approve(appId: string, netId: string, scopes: string[]): string {
      const code = newSecret('code');
      db.query('INSERT OR REPLACE INTO grants VALUES (?, ?, ?, ?, 0, ?)').run(
        appId,
        netId,
        scopes.join(' '),
        hashSecret(code),
        Date.now() + CODE_MS,
      );
      return code;
    },

    redeem(appId: string, code: string) {
      const token = newSecret('user');
      const row = db
        .query<Row, [string, number, string, string, number]>(
          `UPDATE grants SET hash = ?, redeemed = 1, expiresAt = ?
           WHERE appId = ? AND hash = ? AND redeemed = 0 AND expiresAt > ?
           RETURNING appId, netId, scope`,
        )
        .get(
          hashSecret(token),
          Date.now() + TOKEN_MS,
          appId,
          hashSecret(code),
          Date.now(),
        );
      return row && { token, ...toGrant(row) };
    },

    find(appId: string, token: string) {
      const row = db
        .query<Row, [string, string, number]>(
          `SELECT appId, netId, scope FROM grants
           WHERE appId = ? AND hash = ? AND redeemed = 1 AND expiresAt > ?`,
        )
        .get(appId, hashSecret(token), Date.now());
      return row && toGrant(row);
    },

    list(netId: string) {
      return db
        .query<Row, [string, number]>(
          `SELECT appId, netId, scope FROM grants
           WHERE netId = ? AND expiresAt > ?`,
        )
        .all(netId, Date.now())
        .map(toGrant);
    },

    revoke(appId: string, netId: string): void {
      db.query('DELETE FROM grants WHERE appId = ? AND netId = ?').run(
        appId,
        netId,
      );
    },
  };
}

export type Grants = ReturnType<typeof openGrants>;
