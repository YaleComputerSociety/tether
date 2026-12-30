import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
} from 'node:crypto';
import { createTether } from '../src/server.ts';
import { createClient } from '../sdk/client.ts';
import { redirect } from '../src/html.ts';
import { endpoints } from '../src/registry.ts';
import { hashSecret, newSecret } from '../src/grants.ts';
import { coursetable } from './coursetable.ts';
import { yalies } from './yalies.ts';

const netId = process.argv[2] ?? 'abc123';
const TETHER = 'http://localhost:4000';
const CAS = process.env.CAS_URL || 'http://localhost:4001';
const YALIES = 'http://localhost:4002';
const COURSETABLE = process.env.COURSETABLE_URL || 'http://localhost:4003';

const signingKey =
  process.env.SIGNING_KEY ||
  generateKeyPairSync('ed25519')
    .privateKey.export({ format: 'der', type: 'pkcs8' })
    .toString('base64');
const publicKey = createPublicKey(
  createPrivateKey({
    key: Buffer.from(signingKey, 'base64'),
    format: 'der',
    type: 'pkcs8',
  }),
);

const apiKey = newSecret('tether');
const redirectUri = `${YALIES}/callback`;

const serve = (
  url: string,
  fetch: (req: Request) => Response | Promise<Response>,
) => Bun.serve({ hostname: 'localhost', port: new URL(url).port, fetch });

serve(
  TETHER,
  createTether({
    publicUrl: TETHER,
    casUrl: CAS,
    signingKey,
    dbPath: ':memory:',
    registry: {
      providers: { coursetable: COURSETABLE },
      endpoints,
      apps: {
        yalies: {
          name: 'Yalies',
          keyHash: hashSecret(apiKey),
          redirectUri,
          endpoints: ['coursetable/friends'],
        },
      },
    },
  }),
);

serve(
  YALIES,
  yalies(
    createClient({
      tetherUrl: TETHER,
      appId: 'yalies',
      apiKey,
      redirectUri,
    }),
  ),
);

if (!process.env.CAS_URL)
  serve(CAS, (req) => {
    const url = new URL(req.url);
    if (url.pathname !== '/login')
      return new Response(`<cas:user>${netId}</cas:user>`);
    const service = new URL(url.searchParams.get('service')!);
    service.searchParams.set('ticket', 'demo');
    return redirect(service.href);
  });

if (!process.env.COURSETABLE_URL) serve(COURSETABLE, coursetable(publicKey));

console.log(
  process.env.CAS_URL
    ? `Open ${YALIES}`
    : `Open ${YALIES} (no real sign-in, you are ${netId})`,
);
if (process.env.COURSETABLE_URL)
  console.log(
    `Start CourseTable with TETHER_PUBLIC_KEY=${publicKey.export({ format: 'der', type: 'spki' }).toString('base64')}`,
  );
