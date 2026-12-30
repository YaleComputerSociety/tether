import { createPrivateKey } from 'node:crypto';
import { createApi } from './api.ts';
import { openGrants } from './grants.ts';
import { apps, endpoints, type Registry } from './registry.ts';
import { createWeb } from './web.ts';

export interface TetherOptions {
  publicUrl: string;
  casUrl: string;
  signingKey: string;
  dbPath: string;
  registry: Registry;
}

export function createTether(options: TetherOptions) {
  const grants = openGrants(options.dbPath);
  const signingKey = createPrivateKey({
    key: Buffer.from(options.signingKey, 'base64'),
    format: 'der',
    type: 'pkcs8',
  });
  const api = createApi({ ...options, grants, signingKey });
  const web = createWeb({ ...options, grants });

  return (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    return url.pathname === '/token' || url.pathname.startsWith('/v1/')
      ? api(req, url)
      : web(req, url);
  };
}

if (import.meta.main) {
  function env(name: string): string {
    const value = process.env[name];
    if (!value)
      throw new Error(
        `Missing environment variable ${name}. See .env.example.`,
      );
    return value;
  }

  const tether = createTether({
    publicUrl: env('PUBLIC_URL'),
    casUrl: env('CAS_URL'),
    signingKey: env('SIGNING_KEY'),
    dbPath: env('DB_PATH'),
    registry: {
      providers: { coursetable: env('COURSETABLE_URL') },
      endpoints,
      apps,
    },
  });

  const server = Bun.serve({
    port: Number(env('PORT')),
    development: false,
    maxRequestBodySize: 16 * 1024,
    fetch: tether,
  });
  console.log(`Tether listening on ${server.url}`);
}
