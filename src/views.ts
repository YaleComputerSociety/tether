import { html, type Html } from './html.ts';
import type { Account } from './web.ts';

// Mirrors the identity banner in the Yalies profile menu.
const accountMenu = html`<span id="fullname"></span>
  <div class="account">
    <button
      type="button"
      id="account"
      aria-label="Account menu"
      aria-expanded="false"
      aria-controls="account-menu"
    >
      <img class="avatar" src="/api/avatar" alt="" width="38" height="38" />
      <span class="initials" hidden></span>
    </button>
    <div id="account-menu" hidden>
      <div class="identity">
        <img class="backdrop" src="/api/background" alt="" />
        <img
          class="avatar"
          src="/api/avatar"
          alt="Your Yalemoji"
          width="104"
          height="104"
        />
        <span class="initials" hidden></span>
        <a
          class="create"
          href="https://yalemoji.com/create?ref=tether"
          target="_blank"
          rel="noopener noreferrer"
          >Make your Yalemoji</a
        >
        <a
          class="edit"
          href="https://yalemoji.com/editor?ref=tether"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Edit your Yalemoji"
          title="Edit your Yalemoji"
          ><img src="/logos/yalemoji_edit.svg" alt="" width="20" height="16"
        /></a>
      </div>
      <button type="button" id="logout">Sign out</button>
    </div>
  </div>`;
export function screen(
  title: string,
  content: Html,
  status = 200,
  user?: Account,
) {
  return new Response(
    html`<!doctype html>
      <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title>${title} · Tether</title>
          <link rel="stylesheet" href="/style.css" />
          <script defer src="/ui.js"></script>
        </head>
        <body data-revision="${user?.revision ?? ''}">
          <header>
            <div class="bar">
              <a class="brand" href="/"
                ><svg
                  width="21"
                  height="28"
                  viewBox="0 0 21 28"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="0.8"
                  stroke-linecap="round"
                  aria-hidden="true"
                >
                  <path
                    class="links"
                    d="M6.3 14.5 9.1 7.8M4.5 23.4 7.4 16.6M9.1 17.4 11.9 10.6M13.6 11.4 16.5 4.6M11.9 20.2 14.7 13.5"
                  />
                  <path
                    d="M1 27 6.3 14.5M9.1 7.8 12 1M3 27 4.5 23.4M7.4 16.6 14 1M5 27 9.1 17.4M11.9 10.6 16 1M7 27 13.6 11.4M16.5 4.6 18 1M9 27 11.9 20.2M14.7 13.5 20 1"
                  /></svg
                >Tether</a
              >
              ${user ? accountMenu : ''}
            </div>
          </header>
          <main>
            <h1>${title}</h1>
            ${content}
            <p role="alert" id="error"></p>
          </main>
        </body>
      </html>`.markup,
    { status, headers: { 'content-type': 'text/html; charset=utf-8' } },
  );
}
const logo = (icon?: string) =>
  icon ? html`<img alt="" width="24" height="24" src="/logos/${icon}" />` : '';
export const connected = (user: Account) =>
  screen(
    user.products.some((p) => p.enabled)
      ? 'You’re all set to start using connections'
      : 'Saved. No products are connected',
    html`<svg
        class="done"
        width="56"
        height="56"
        viewBox="0 0 56 56"
        fill="none"
        aria-hidden="true"
      >
        <circle cx="28" cy="28" r="28" />
        <path d="M17 29l8 8 15-17" />
      </svg>
      <a class="again" href="/grants">Edit connections</a>
      <p role="status"></p>`,
    200,
    user,
  );
export function permissions(user: Account, fields?: Record<string, string>) {
  return screen(
    'Enhance your experience by connecting products',
    html` <p class="intro">
        All services you select can exchange data with each other. You can
        always come back to this page to adjust permissions.
      </p>
      ${user.legacy ? html`<p>Your previous connections are paused. Review and save your choices to start sharing between products.</p>` : ''}
      ${
        user.products.length
          ? html`<form
              method="post"
              action="/authorize"
              data-callback="${!!fields}"
              data-first="${user.first}"
              autocomplete="off"
            >
              <input type="hidden" name="revision" value="${user.revision}" />
              ${Object.entries(fields ?? {}).map(([key, value]) => html`<input type="hidden" name="${key}" value="${value}" />`)}
              <div class="products">
                <label class="row all"
                  ><input type="checkbox" id="select-all" />Select all</label
                >
                ${user.products.map(
                  (p) =>
                    html`<section>
                      <div class="row">
                        <input
                          type="checkbox"
                          name="product"
                          aria-label="${p.name}"
                          value="${p.id}"
                          ${p.enabled ? 'checked' : ''}
                        />
                        <button
                          type="button"
                          aria-expanded="false"
                          aria-controls="options-${p.id}"
                        >
                          ${logo(p.icon)}${p.name}
                          <svg
                            width="16"
                            height="16"
                            viewBox="0 0 16 16"
                            aria-hidden="true"
                          >
                            <path
                              d="M6 3l5 5-5 5"
                              stroke="currentColor"
                              fill="none"
                              stroke-width="1.6"
                            />
                          </svg>
                        </button>
                      </div>
                      <fieldset
                        id="options-${p.id}"
                        hidden
                        aria-label="${p.name} permissions"
                        ${p.enabled ? '' : 'disabled'}
                      >
                        ${p.endpoints.map((e) => html`<label><input type="checkbox" name="${e.scope === 'all' ? 'all' : 'endpoint'}" value="${e.scope === 'all' ? p.id : e.scope}" ${e.selected ? 'checked' : ''} />${e.description}</label>`)}
                      </fieldset>
                    </section>`,
                )}
              </div>
              <div class="actions">
                <button class="primary">
                  ${user.first ? 'Connect all' : 'Save connections'}
                </button>
              </div>
              <noscript>Enable JavaScript to manage connections.</noscript>
            </form>`
          : html`<p class="empty">No products are available yet.</p>`
      }
      <p role="status"></p>`,
    200,
    user,
  );
}
