// Local fixtures only. No routes or availability flags here enter the production registry.
import type { KeyObject } from 'node:crypto';
import { verifyAssertion } from '../sdk/assertion.ts';
import { hashSecret } from '../src/grants.ts';
import { endpoints, products, type Registry } from '../src/registry.ts';

const samples = {
  'yalies/profile': [
    'Profile information',
    { first_name: 'Jamie', last_name: 'Chen' },
  ],
  'yalies/academic': ['Academic information', { classYear: 2028 }],
  'yalies/college': ['Residential college', { college: 'Sample college' }],
  'yaleclubs/following': ['Followed clubs', { clubs: ['Sample club'] }],
  'yaleclubs/leaderships': ['Leadership positions', { roles: ['Treasurer'] }],
} as const;

export function demoRegistry(
  origins: Registry['providers'],
  keys: Record<string, string>,
): Registry {
  const routes = { ...endpoints };
  for (const [scope, [description]] of Object.entries(samples)) {
    routes[scope] = { description, user: true, path: '/sample/' + scope };
  }
  const apps: Registry['apps'] = {};
  for (const [app, key] of Object.entries(keys)) {
    apps[app] = {
      name: products[app]!.name,
      keyHash: hashSecret(key),
      endpoints: Object.keys(routes).filter(
        (scope) => !scope.startsWith(app + '/'),
      ),
    };
  }
  return {
    providers: origins,
    apps,
    endpoints: routes,
    products: {
      ...products,
      yaleclubs: { ...products.yaleclubs!, available: true },
    },
  };
}

export function sampleProvider(
  provider: string,
  publicKey: KeyObject,
  student: string,
) {
  return (req: Request) => {
    const url = new URL(req.url);
    const profile =
      provider === 'yalies' && url.pathname === '/api/tether/profile';
    const scope = profile
      ? 'yalies/profile'
      : url.pathname.slice('/sample/'.length);
    if (
      (!profile && url.pathname !== '/sample/' + scope) ||
      !scope.startsWith(provider + '/') ||
      !Object.hasOwn(samples, scope)
    )
      return new Response(null, { status: 404 });
    const claims = verifyAssertion(
      publicKey,
      req.headers.get('authorization')?.replace(/^Bearer /, '') ?? '',
      { aud: provider, path: url.pathname + url.search },
    );
    if (claims?.sub !== student) return new Response(null, { status: 401 });
    return Response.json(samples[scope as keyof typeof samples][1]);
  };
}
