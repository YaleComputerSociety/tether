import type { KeyObject } from 'node:crypto';
import { verifyAssertion } from '../sdk/assertion.ts';

const friends = [
  { netId: 'test0001', name: 'John Doe' },
  { netId: 'test0002', name: 'Jane Doe' },
  { netId: 'test0003', name: null },
];

export function coursetable(publicKey: KeyObject) {
  return (req: Request): Response => {
    const { pathname, search } = new URL(req.url);
    const claims = verifyAssertion(
      publicKey,
      req.headers.get('authorization')?.slice('Bearer '.length) ?? '',
      { aud: 'coursetable', path: pathname + search },
    );
    if (!claims?.sub) return new Response(null, { status: 401 });
    if (
      pathname === '/api/tether/worksheet' ||
      pathname === '/api/tether/wishlist'
    )
      return Response.json([]);
    if (pathname !== '/api/tether/friends')
      return new Response(null, { status: 404 });
    return Response.json({ friends });
  };
}
