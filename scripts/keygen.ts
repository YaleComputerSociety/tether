import { generateKeyPairSync } from 'node:crypto';
import { hashSecret, newSecret } from '../src/grants.ts';

const appId = process.argv[2];

if (appId) {
  const key = newSecret('tether');
  console.log(`API key (send it to the app's team, you will not see it again):
  ${key}

Add this to apps in src/registry.ts and fill in the blanks:
  '${appId}': {
    name: '',
    keyHash: '${hashSecret(key)}',
    redirectUri: '',
    endpoints: [],
  },`);
} else {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const base64 = (key: typeof privateKey, type: 'pkcs8' | 'spki') =>
    key.export({ format: 'der', type }).toString('base64');

  console.log('Keep the first one secret.\n');
  console.log(`Tether:      SIGNING_KEY=${base64(privateKey, 'pkcs8')}`);
  console.log(`CourseTable: TETHER_PUBLIC_KEY=${base64(publicKey, 'spki')}`);
}
