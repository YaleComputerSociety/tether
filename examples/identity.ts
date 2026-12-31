import { challenge } from '../src/auth.ts';
import { random } from '../src/grants.ts';
import { redirect } from '../src/html.ts';

export function identity(origin: string, secret: string, user: () => string) {
  if (
    process.env.NODE_ENV === 'production' ||
    !origin.startsWith('http://localhost:')
  )
    throw Error('Local only');
  const codes = new Map<
    string,
    { challenge: string; user: string; expires: number }
  >();
  const callback = origin + '/auth/yalies/callback';
  return async (req: Request) => {
    const url = new URL(req.url);
    const p = url.searchParams;
    if (
      url.pathname === '/v3/tether/authorize' &&
      p.get('redirect_uri') === callback &&
      p.get('client_id') === 'tether' &&
      p.get('code_challenge_method') === 'S256' &&
      p.get('code_challenge') &&
      p.get('state')
    ) {
      const code = random();
      codes.set(code, {
        challenge: p.get('code_challenge')!,
        user: user(),
        expires: Date.now() + 60000,
      });
      return redirect(
        callback + '?' + new URLSearchParams({ code, state: p.get('state')! }),
      );
    }
    if (
      url.pathname === '/v3/tether/exchange' &&
      req.method === 'POST' &&
      req.headers.get('authorization') === 'Bearer ' + secret
    ) {
      const body = (await req.json()) as Record<string, string>;
      const known = codes.get(body.code!);
      codes.delete(body.code!);
      if (
        known &&
        known.expires > Date.now() &&
        body.client_id === 'tether' &&
        body.redirect_uri === callback &&
        known.challenge === challenge(body.code_verifier!)
      )
        return Response.json({ netId: known.user });
    }
    return new Response(null, { status: 400 });
  };
}
