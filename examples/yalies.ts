import type { createClient } from '../sdk/client.ts';
import { html, page } from '../src/html.ts';

// Single-student mock. A production backend persists tokens and its cursor together.
export function yalies(
  client: ReturnType<typeof createClient>,
  student: string,
  tetherUrl: string,
) {
  let cursor = 0;
  let token: string | undefined;
  return async (req: Request) => {
    if (new URL(req.url).pathname !== '/')
      return new Response(null, { status: 404 });
    const batch = await client.connections(cursor);
    for (const delivery of batch.codes) {
      const result = await client.redeem(delivery.code);
      if (result.netId === student) token = result.token;
      cursor = delivery.id;
    }
    const manage = html`<a href="${tetherUrl}/">Manage connections</a>`;
    if (token) {
      try {
        const { friends } = await client.get<{
          friends: { netId: string; name: string | null }[];
        }>('coursetable/friends', token);
        return page(
          'Your CourseTable friends',
          html`<ul>
              ${friends.map((f) => html`<li>${f.name ?? f.netId}</li>`)}
            </ul>
            ${manage}`,
        );
      } catch {
        return page(
          'Yalies',
          html`<p>Friends unavailable.</p>
            ${manage}`,
        );
      }
    }
    return page('Yalies', manage);
  };
}
