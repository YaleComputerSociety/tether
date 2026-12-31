import type { KeyObject } from 'node:crypto';
import { signAssertion } from '../sdk/assertion.ts';

// These self-lookups only take the identity from the authenticated session.
// No route accepts a consumer key, a browser-selected subject or a path.
export function accountHeader(
  yaliesUrl: string,
  signingKey: KeyObject,
  avatarKey?: string,
  request: typeof fetch = fetch,
) {
  async function asset(
    netId: string,
    field: 'png_url' | 'background_url',
    file: string,
    type: string,
  ) {
    if (!avatarKey) return null;
    const signal = AbortSignal.timeout(3500);
    try {
      const lookup = await request(
        'https://www.yalemoji.com/api/v1/users/' + encodeURIComponent(netId),
        {
          redirect: 'error',
          signal,
          headers: { authorization: 'Bearer ' + avatarKey },
        },
      );
      if (!lookup.ok) return null;
      const result = (await lookup.json()) as {
        netid: string;
        avatar?: { png_url?: string; background_url?: string };
      };
      const url = result.avatar?.[field];
      if (
        result.netid !== netId ||
        typeof url !== 'string' ||
        !/^https:\/\/storage\.googleapis\.com\/[\w.-]+\/avatars\/[\w-]+\/\d+\/[a-z]+\.[a-z]+$/.test(
          url,
        ) ||
        !url.endsWith('/' + file)
      )
        return null;
      const res = await request(url, { redirect: 'error', signal });
      if (!res.ok || res.headers.get('content-type')?.split(';')[0] !== type)
        return null;
      return new Response(res.body, { headers: { 'content-type': type } });
    } catch {
      return null;
    }
  }
  return {
    async name(netId: string) {
      const path = '/api/tether/profile';
      const assertion = signAssertion(signingKey, {
        aud: 'yalies',
        app: 'tether',
        sub: netId,
        path,
      });
      try {
        const res = await request(yaliesUrl + path, {
          redirect: 'error',
          signal: AbortSignal.timeout(3000),
          headers: { authorization: 'Bearer ' + assertion },
        });
        if (!res.ok) return null;
        const person = (await res.json()) as {
          first_name?: unknown;
          last_name?: unknown;
        };
        return (
          [person.first_name, person.last_name]
            .filter((v) => typeof v === 'string')
            .join(' ')
            .trim()
            .slice(0, 160) || null
        );
      } catch {
        return null;
      }
    },
    avatar: (netId: string) =>
      asset(netId, 'png_url', 'avatar.png', 'image/png'),
    background: (netId: string) =>
      asset(netId, 'background_url', 'background.svg', 'image/svg+xml'),
  };
}
