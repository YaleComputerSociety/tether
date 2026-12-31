import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
} from 'node:crypto';
import { createTether } from '../src/server.ts';
import { temporaryDatabase } from '../test/postgres.ts';
import { createClient } from '../sdk/client.ts';
import { identity } from './identity.ts';
import { demoRegistry, sampleProvider } from './ecosystem.ts';
import { newSecret } from '../src/grants.ts';
import { coursetable } from './coursetable.ts';
import { yalies } from './yalies.ts';

const netId = process.argv[2] ?? 'abc123';
const base = Number(process.env.DEMO_PORT ?? 4000);
const at = (offset: number) => 'http://localhost:' + (base + offset);
const TETHER = at(0);
const clientSecret = newSecret('mock');
const mock = identity(TETHER, clientSecret, () => netId);
const YALIES = at(2);
const COURSETABLE = process.env.COURSETABLE_URL || at(3);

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

const keys = {
  yalies: newSecret('tether'),
  coursetable: newSecret('tether'),
  yaleclubs: newSecret('tether'),
};
const origins = {
  yalies: YALIES,
  coursetable: COURSETABLE,
  yaleclubs: at(4),
};

const serve = (
  url: string,
  fetch: (req: Request) => Response | Promise<Response>,
) => Bun.serve({ hostname: 'localhost', port: new URL(url).port, fetch });

serve(
  TETHER,
  (
    await createTether({
      publicUrl: TETHER,
      yaliesUrl: YALIES,
      clientSecret,
      signingKey,
      databaseUrl: await temporaryDatabase(),
      registry: demoRegistry(origins, keys),
    })
  ).fetch,
);

const consumer = yalies(
  createClient({ tetherUrl: TETHER, appId: 'yalies', apiKey: keys.yalies }),
  netId,
  TETHER,
);
const directory = sampleProvider('yalies', publicKey, netId);
serve(YALIES, (req) => {
  const path = new URL(req.url).pathname;
  if (path.startsWith('/v3/tether/')) return mock(req);
  if (path === '/api/tether/profile') return directory(req);
  if (path.startsWith('/sample/')) return directory(req);
  return consumer(req);
});
serve(origins.yaleclubs, sampleProvider('yaleclubs', publicKey, netId));
if (!process.env.COURSETABLE_URL) serve(COURSETABLE, coursetable(publicKey));
console.log('Local demo at ' + TETHER + ' and ' + YALIES);
if (process.env.COURSETABLE_URL)
  console.log(
    `Start CourseTable with TETHER_PUBLIC_KEY=${publicKey.export({ format: 'der', type: 'spki' }).toString('base64')}`,
  );
