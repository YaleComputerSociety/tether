import { createHash } from 'node:crypto';
import type { Database } from 'bun:sqlite';
import { hashSecret, random } from './grants.ts';
import { redirect } from './html.ts';
import { validNetId } from './registry.ts';
import { rateLimit } from './api.ts';

export interface AuthOptions {
  publicUrl: string;
  yaliesUrl: string;
  clientSecret: string;
  sessionSeconds?: number;
}
// Yalies allows ten minutes for CAS. Outlast it so a slow sign-in can still finish.
const loginSeconds = 660;
export const challenge = (s: string) =>
  createHash('sha256').update(s).digest('base64url');
export function auth(
  db: Database,
  { publicUrl, yaliesUrl, clientSecret, sessionSeconds = 3600 }: AuthOptions,
) {
  db.exec(`CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,netId TEXT,expires INTEGER);
 CREATE TABLE IF NOT EXISTS logins(hash TEXT PRIMARY KEY,state TEXT,verifier TEXT,destination TEXT,expires INTEGER);`);
  const secure = publicUrl.startsWith('https:');
  const prefix = secure ? '__Host-tether_' : 'tether_';
  const cookie = (name: string, value: string, seconds: number) =>
    prefix +
    name +
    '=' +
    value +
    '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' +
    seconds +
    (secure ? '; Secure' : '');
  function key(req: Request, name: string) {
    const value = req.headers
      .get('cookie')
      ?.split(/;\s*/)
      .find((p) => p.startsWith(prefix + name + '='))
      ?.split('=')[1];
    return hashSecret(value ?? '');
  }
  const callback = publicUrl + '/auth/yalies/callback';
  const limit = rateLimit(600);
  function logout(req: Request) {
    db.query('DELETE FROM sessions WHERE hash=?').run(key(req, 'session'));
    db.query('DELETE FROM logins WHERE hash=?').run(key(req, 'login'));
    return cookie('session', '', 0);
  }
  function session(req: Request) {
    const hash = key(req, 'session');
    const row = db
      .query<{ netId: string }, [string, number]>(
        'SELECT netId FROM sessions WHERE hash=? AND expires>?',
      )
      .get(hash, Date.now());
    return row && { netId: row.netId, csrf: hashSecret('csrf:' + hash) };
  }
  function start(next: string) {
    if (!limit('start'))
      return new Response('Try again in a minute.', { status: 429 });
    if (
      !/^\/(?:grants|connect|connected|authorize)?(?:\?[^#\\\s]*)?$/.test(
        next,
      ) ||
      next.length > 4096 ||
      new URL(next, publicUrl).origin !== publicUrl
    )
      return new Response('Invalid destination', { status: 400 });
    const state = random(),
      verifier = random(),
      binding = random();
    db.query('DELETE FROM logins WHERE expires<=?').run(Date.now());
    db.query('DELETE FROM sessions WHERE expires<=?').run(Date.now());
    db.query('INSERT INTO logins VALUES(?,?,?,?,?)').run(
      hashSecret(binding),
      state,
      verifier,
      next,
      Date.now() + loginSeconds * 1000,
    );
    const query = new URLSearchParams({
      client_id: 'tether',
      state,
      code_challenge: challenge(verifier),
      code_challenge_method: 'S256',
      redirect_uri: callback,
    });
    return redirect(yaliesUrl + '/v3/tether/authorize?' + query, {
      'set-cookie': cookie('login', binding, loginSeconds),
    });
  }
  async function finish(req: Request, p: URLSearchParams) {
    if (!limit('callback')) return null;
    const state = p.get('state');
    if (!state || p.getAll('state').length !== 1) return null;
    const tx = db
      .query<
        { verifier: string; destination: string },
        [string, string, number]
      >(
        'DELETE FROM logins WHERE hash=? AND state=? AND expires>? RETURNING verifier,destination',
      )
      .get(key(req, 'login'), state, Date.now());
    const code = p.get('code');
    if (!tx || !code || p.size !== 2 || code.length > 2048 || /\s/.test(code))
      return null;
    try {
      const res = await fetch(yaliesUrl + '/v3/tether/exchange', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: {
          authorization: 'Bearer ' + clientSecret,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          client_id: 'tether',
          code,
          code_verifier: tx.verifier,
          redirect_uri: callback,
        }),
      });
      if (
        res.status !== 200 ||
        !/^application\/json(?:;|$)/i.test(
          res.headers.get('content-type') ?? '',
        )
      )
        return null;
      const { netId } = (await res.json()) as { netId: unknown };
      if (!validNetId(netId)) return null;
      logout(req);
      const id = random();
      db.query('INSERT INTO sessions VALUES(?,?,?)').run(
        hashSecret(id),
        netId,
        Date.now() + sessionSeconds * 1000,
      );
      const response = redirect(tx.destination, {
        'set-cookie': cookie('session', id, sessionSeconds),
      });
      response.headers.append('set-cookie', cookie('login', '', 0));
      return response;
    } catch {
      return null;
    }
  }
  return { session, start, finish, logout };
}
