import { sign, verify, type KeyObject } from 'node:crypto';

export interface Claims {
  iss: 'tether';
  aud: string;
  app: string;
  path: string;
  sub?: string;
  iat: number;
  exp: number;
}

const encode = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

export function signAssertion(
  privateKey: KeyObject,
  claims: Pick<Claims, 'aud' | 'app' | 'path' | 'sub'>,
): string {
  const iat = Math.floor(Date.now() / 1000);
  const body = [
    encode({ alg: 'EdDSA', typ: 'JWT' }),
    encode({ iss: 'tether', ...claims, iat, exp: iat + 60 }),
  ].join('.');
  const signature = sign(null, Buffer.from(body), privateKey);
  return `${body}.${signature.toString('base64url')}`;
}

export function verifyAssertion(
  publicKey: KeyObject,
  token: string,
  expected: Pick<Claims, 'aud' | 'path'>,
): Claims | null {
  const [header, payload, signature] = token.split('.');
  if (!header || !payload || !signature) return null;
  const signed = verify(
    null,
    Buffer.from(`${header}.${payload}`),
    publicKey,
    Buffer.from(signature, 'base64url'),
  );
  if (!signed) return null;
  const claims = JSON.parse(
    Buffer.from(payload, 'base64url').toString(),
  ) as Claims;
  return claims.iss === 'tether' &&
    claims.aud === expected.aud &&
    claims.path === expected.path &&
    claims.exp > Date.now() / 1000
    ? claims
    : null;
}
