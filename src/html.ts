export class Html {
  constructor(readonly markup: string) {}
}

const render = (value: unknown): string => {
  if (value instanceof Html) return value.markup;
  if (Array.isArray(value)) return value.map(render).join('');
  return String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
};

export const html = (strings: TemplateStringsArray, ...values: unknown[]) =>
  new Html(String.raw({ raw: strings }, ...values.map(render)));

const style = `
  body { font: 16px/1.5 system-ui; max-width: 26rem; margin: 4rem auto; padding: 0 1rem }
  button { font: inherit; padding: .35rem 1rem; margin-right: .5rem }
`;

export const page = (title: string, body: Html, status = 200): Response =>
  new Response(
    html`<!doctype html>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width" />
      <title>${title}</title>
      <style>
        ${new Html(style)}
      </style>
      <h1>${title}</h1>
      ${body}`.markup,
    {
      status,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy':
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      },
    },
  );

export const redirect = (
  location: string,
  headers: { [name: string]: string } = {},
): Response =>
  new Response(null, { status: 302, headers: { location, ...headers } });
