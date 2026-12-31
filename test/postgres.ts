// A fresh, empty database for a test file or the demo. Uses the server at
// TEST_DATABASE_URL if set, otherwise starts a throwaway one from a local install.
import { SQL } from 'bun';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

let server: string | undefined;
const scan = (cwd: string) => ({ cwd, absolute: true, followSymlinks: true });

function start() {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  // Some client-only packages ship initdb without the server, so look for that.
  const postgres =
    Bun.which('postgres') ??
    [
      ...['/opt/homebrew/opt', '/usr/local/opt'].flatMap((cwd) =>
        existsSync(cwd)
          ? [...new Bun.Glob('postgresql*/bin/postgres').scanSync(scan(cwd))]
          : [],
      ),
      ...(existsSync('/usr/lib/postgresql')
        ? new Bun.Glob('*/bin/postgres').scanSync(scan('/usr/lib/postgresql'))
        : []),
    ]
      .sort()
      .at(-1);
  if (!postgres)
    throw Error('Install PostgreSQL, or set TEST_DATABASE_URL to a server');
  const bin = (name: string) => join(dirname(postgres), name);
  const dir = mkdtempSync(join(tmpdir(), 'tether-pg-'));
  const probe = Bun.listen({
    hostname: 'localhost',
    port: 0,
    socket: { data() {} },
  });
  const { port } = probe;
  probe.stop(true);
  const run = (...cmd: string[]) => {
    const { exitCode, stderr } = Bun.spawnSync(cmd, { stdout: 'ignore' });
    if (exitCode) throw Error(cmd[0] + ' failed: ' + stderr);
  };
  // Exit hooks do not run under `bun test` or on a crash, so a watcher cleans up.
  Bun.spawn(
    [
      'sh',
      '-c',
      'while kill -0 "$0" 2>/dev/null; do sleep 0.5; done; "$1" -D "$2" -m immediate stop; rm -rf "$2"',
      ...[String(process.pid), bin('pg_ctl'), dir],
    ],
    { stdio: ['ignore', 'ignore', 'ignore'], detached: true },
  ).unref();
  run(bin('initdb'), '-D', dir, '-U', 'tether', '-A', 'trust', '--no-sync');
  const settings = `-p ${port} -c listen_addresses=localhost -c unix_socket_directories='' -c fsync=off`;
  run(
    ...[bin('pg_ctl'), '-D', dir, '-w', '-l', join(dir, 'log')],
    ...['-o', settings, 'start'],
  );
  return `postgres://tether@localhost:${port}/postgres`;
}

export async function temporaryDatabase() {
  server ??= start();
  const name = 'tether_' + randomBytes(6).toString('hex');
  const admin = new SQL(server, { max: 1 });
  await admin.unsafe(`CREATE DATABASE ${name}`);
  await admin.close();
  const url = new URL(server);
  url.pathname = '/' + name;
  return url.href;
}
