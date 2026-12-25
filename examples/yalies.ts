import { randomUUID } from 'node:crypto';
import type { createClient } from '../sdk/client.ts';
import { html, page } from '../src/html.ts';

interface Friends {
  friends: { netId: string; name: string | null }[];
}

export function yalies(tether: ReturnType<typeof createClient>) {
  const states = new Set<string>();

  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);

    if (url.pathname === '/') {
      const state = randomUUID();
      states.add(state);
      const connect = tether.authorizeUrl(['coursetable/friends'], state);
      return page('Yalies', html`<p><a href="${connect}">Connect</a></p>`);
    }

    const known = states.delete(url.searchParams.get('state') ?? '');
    if (url.pathname !== '/callback' || !known)
      return page('Not found', html`<p><a href="/">Start again</a></p>`, 404);

    const code = url.searchParams.get('code');
    if (!code)
      return page('Yalies', html`<p>Not connected. <a href="/">Back</a></p>`);

    const { token } = await tether.redeem(code);
    const { friends } = await tether.get<Friends>('coursetable/friends', token);
    return page(
      'Your CourseTable friends',
      html`<ul>
          ${friends.map((f) => html`<li>${f.name ?? f.netId}</li>`)}
        </ul>
        <p><a href="/">Back</a></p>`,
    );
  };
}
