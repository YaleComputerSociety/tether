# Tether

Students choose participating products once. Enabling a product lets it receive data and share its selected endpoints with other enabled products wherever a developer allowlist permits. Turning off every endpoint leaves the product able to receive information. Turning off the product stops both directions. Service endpoints are independent of student choices.

Tether lets Yale Computer Society applications request approved data from each other. It serves the student interface, consumer API and signed provider requests in one Bun process. The public origin is configurable.

## Local development

Run `bun install --frozen-lockfile`, then `bun run demo`. Open http://localhost:4000 for setup or http://localhost:4002 for the sample consumer. The demo registers Yalies, CourseTable and YaleClubs as both providers and consumers. It uses an in-memory database, loopback services, a mock Yalies handoff and sample data. These demo endpoints do not enable production integrations. Run without a production .env file. The demo refuses production mode. The production entry point has no mock login.

Run `bun run check` for Prettier, TypeScript and Bun tests. Tests open ephemeral loopback ports. Run `bun run build` to produce dist/server.js. Keep public/ beside dist/. Use `bun start` for source or `bun run start:prod` for the production bundle.

## Deploy one instance

1. Configure the variables below from .env.example in a restricted environment file or secret manager. Use exact origins without paths or trailing slashes.
2. Generate keys offline with `bun run keygen`. Keep the PKCS#8 Ed25519 private key on Tether and give only the SPKI public key to providers as TETHER_PUBLIC_KEY. Run `bun run keygen yalies` for a separate API key. Give the plaintext to the Yalies backend and configure its printed SHA-256 hex digest on Tether. Generate the shared login credential separately with `openssl rand -hex 32`. Keep terminal output private.
3. Complete the Yalies integration below. Configure CourseTable to verify signed requests and confirm each route works before adding it to COURSETABLE_SCOPES. An empty list prevents reads while leaving preferences visible. The adjacent CourseTable checkout is not required to build Tether.
4. Mount persistent local storage at /data writable by the bun user. Use one process per database so that grant changes invalidate the entire in-memory cache. Build and run from this directory, or use the equivalent Bun commands above.

```sh
docker build -t tether .
docker run -d --name tether --restart unless-stopped --env-file .env \
  -v tether-data:/data -p 127.0.0.1:4000:4000 tether
```

5. Point the intended hostname to the host and configure HTTPS with the example Caddyfile. Restrict the Bun port to the proxy. Disable request logging and tracing of URLs, headers and bodies at every layer, including proxy errors. Check GET /healthz for HTTP 200 and exercise sign-in, partial sharing, background reads and revocation in staging. The health endpoint checks process availability only.

| Variable                    | Production value                                                                 |
| --------------------------- | -------------------------------------------------------------------------------- |
| NODE_ENV                    | production                                                                       |
| PORT                        | 4000                                                                             |
| PUBLIC_URL                  | https://tether.yalies.io (retained name for TETHER_PUBLIC_URL)                   |
| YALIES_API_URL              | https://api.yalies.io                                                            |
| YALIES_TETHER_CLIENT_SECRET | Dedicated login secret, at least 32 characters                                   |
| YALIES_API_KEY_HASH         | Digest of the independent consumer key                                           |
| COURSETABLE_URL             | Exact provider API origin                                                        |
| COURSETABLE_SCOPES          | Space-separated verified endpoint IDs, no surrounding quotes in Docker env files |
| SIGNING_KEY                 | Base64 private key                                                               |
| DB_PATH                     | /data/tether.sqlite                                                              |
| SESSION_SECONDS             | Optional, defaults to 3600, maximum 2592000                                      |

Sessions use hashed opaque cookies and SQLite, so no session signing secret is needed. Authentication transactions last eleven minutes, just longer than the ten Yalies allows for CAS. The application limits starts and callbacks separately to 600 per minute globally and authenticated API calls to 120 per minute per consumer.

### Google Cloud

Production runs on one VM named `tether` in the `yalies` project, us-central1-a, with SQLite on the separate `tether-data` disk. Cloud Run is unsuitable because its local disk does not survive restarts. `bash deploy/gcp.sh` creates or updates everything from the working tree and restarts the VM. Set COURSETABLE_SCOPES in the environment of that command on every deploy, since an unset value turns CourseTable reads off.

The VM reads its secrets at boot from Secret Manager: `tether-signing-key`, `yalies-tether-client-secret` and `yalemoji-tether-api-key` (project `yalemoji`). Give the Yalies backend `tether-yalies-api-key`. deploy/startup.sh starts Caddy once the hostname resolves directly to the static IP, so keep the Cloudflare record DNS only. The VM has no public SSH. Read its boot log with `gcloud compute instances get-serial-port-output tether --zone us-central1-a --project yalies`.

### Backup and recovery

Use SQLite's online backup on the host or a maintenance container with the same volume mounted. Keep encrypted backups on separate restricted storage. Back up before upgrading.

```sh
umask 077
sqlite3 /data/tether.sqlite ".backup '/backup/tether.sqlite'"
sqlite3 /backup/tether.sqlite "PRAGMA integrity_check"
```

Test recovery offline. Stop the service, retain the current database and its WAL and SHM files together, then restore into a fresh directory with correct ownership. Invalidate sessions, logins and codes in the restored copy. Coordinate delivery cursor recovery with each backend after restoring an older database. Reconcile revocations since the backup before accepting traffic. Never restore an old snapshot over active WAL files. Back up credentials separately.

### Preferences and migration

SQLite preferences store one versioned product list per NetID. Each save replaces the list and derives the per-consumer grants atomically. A read requires the current API key, a token belonging to that app, both product selections, the provider endpoint selection, the saved derived scope and the current registry allowlist. Tether repeats the check after forwarding. Revocation cancels delivery of affected in-flight reads even if access is restored before they finish. Unrelated requests and cached responses remain valid. A registry addition cannot expand the saved scope snapshot until another explicit save. Removing the final authorized scope invalidates the credential and pending deliveries. Re-enabling creates a new delivery.

Legacy directional grants are paused until students save ecosystem choices. Prior grants or decision markers cause all choices to start unchecked. Legacy credentials do not transfer. Fresh accounts see checked defaults without any access until save. New products and endpoints start unchecked for returning students.

Reconcile src/grants.ts with Aryan's persistence migration. The adapter uses the original grants primary key, hash and redeemed columns and a maximum expiry value. Keep preferences authoritative and update grants, deliveries and pending codes in the same transaction. Retain cache invalidation on each affected app and student.

## Account header

The authenticated header uses the session NetID only. The browser loads GET /api/name, GET /api/avatar and GET /api/background from Tether. Clicking the avatar opens a menu with the Yalemoji identity banner, matching the Yalies profile menu, and Sign out. These display requests do not create sharing grants. Names and images are not stored in SQLite.

- Configure Yalies with the Tether public key and add `tether:profile` to its `TETHER_PROVIDER_GRANTS` without removing existing entries. Tether signs the self lookup with audience `yalies`, app `tether`, the session subject and exact path `/api/tether/profile`. It displays only first_name and last_name. An unavailable name is omitted.
- Inject `YALEMOJI_API_KEY` from Google Cloud Secret Manager project `yalemoji`, secret `yalemoji-tether-api-key`, version `latest`, into the backend at deployment. Give the runtime identity access only to that secret. Never include it in a build or frontend environment. An absent key, missing portrait or service failure shows the student's initials on dark grey.
- The demo uses a sample name and its initials.

## Yalies integration

Yalies plays two independent roles. The identity callback must be registered exactly. The consumer callback is optional for legacy integrations. Change the configured origins and registrations together for a domain migration.

### Identity provider

- Tether starts at GET /auth/yalies/start. It sends the browser to GET https://api.yalies.io/v3/tether/authorize with client_id=tether, state, code_challenge, code_challenge_method=S256 and redirect_uri=https://tether.yalies.io/auth/yalies/callback.
- Validate the client, exact callback and challenge. Use the existing Yalies session or normal CAS flow. Bind a short-lived random single-use code to the authenticated NetID, client, callback and challenge. Return code and unchanged state to that callback, or error=access_denied and state. No consent page is needed for identity.
- Tether sends POST https://api.yalies.io/v3/tether/exchange with Authorization: Bearer <YALIES_TETHER_CLIENT_SECRET> and JSON below. Authenticate the secret, verify the bindings and unpadded base64url SHA-256 challenge, and consume the code atomically. Return HTTP 200 application/json with only the verified NetID, for example `{"netId":"abc123"}`. Tether accepts 2 to 8 lowercase alphanumeric characters beginning with a letter. Reject invalid exchanges without redirects. Tether consumes its browser transaction before exchange, so failures require a fresh start.

```json
{
  "client_id": "tether",
  "code": "<opaque code>",
  "code_verifier": "<original verifier>",
  "redirect_uri": "https://tether.yalies.io/auth/yalies/callback"
}
```

### Consumer backend

Use sdk/client.ts on the server. Yalies follows the same contract as any other product. Send students to the Tether root to edit preferences. Authentication alone never authorizes a read. The login secret is independent of the consumer API key.

```ts
const client = createClient({
  appId: 'yalies',
  tetherUrl: 'https://tether.yalies.io',
  apiKey: consumerKey,
});

// Run one worker per consumer. Start at 0 only on first use or recovery.
let after = await loadCursor();
for (;;) {
  const batch = await client.connections(after);
  for (const { id, code } of batch.codes) {
    const { netId, token, scope } = await client.redeem(code);
    await storeEncryptedTokenAndCursor(netId, token, scope.split(' '), id);
  }
  await storeCursor(batch.next);
  after = batch.next;
  if (!batch.more) break;
}
```

Implement the storage functions in the consuming backend. Drain pending deliveries on demand before a read with a missing credential or from an existing background job. The consumer needs no browser session, redirect, callback or additional consent. The delivery stream covers **all currently authorized students for that consumer**. Treat the API key as highly privileged. Never expose the stream, tokens, codes or cursor to the browser. Bind reads to the consumer's own verified account or authorized background task.

All requests below use Authorization: Bearer <consumer API key>. POST bodies are JSON.

| SDK                    | Request                                   | Result                                                                                             |
| ---------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------- |
| connections(after)     | POST /connections with `{"after":0}`      | `{codes:[{id,code}],next,more}` with up to 20 deliveries in ascending ID order. No NetID selector. |
| redeem(code)           | POST /token with `{"code":"..."}`         | `{netId,token,scope}` with space-separated scopes. One use, 60 seconds, app and student bound.     |
| status(token)          | POST /connection with Tether-User-Token   | `{netId,scopes}` with the current array of approved scopes.                                        |
| get(name,token,params) | GET /v1/<endpoint> with Tether-User-Token | Provider JSON. Omit the token for service requests.                                                |

Store each credential and delivery ID together before advancing. Redemption rotates the single app/student token. Re-reading a page issues fresh codes, so retry from the last committed cursor after failures. Hold the worker lock across redeem and store, since a second redemption invalidates the first token. To recover one student, request connections(id - 1) with the stored delivery ID and redeem only the code whose ID matches. Restart from zero if stored tokens or cursors are lost, if Tether's database is restored, or after an endpoint was switched off and on again. Replay returns only currently authorized students and replaces every token it redeems. Pace it within the 120 requests per minute shared with live reads, and redeem each page within 60 seconds. A scope edit keeps the token while at least one allowed scope remains. Use status to refresh local scope information. After revocation the old token cannot be used. A later reconnection gets a new delivery ID. Never use a browser-supplied NetID for token selection.

For example, call `client.get('coursetable/worksheet', token, {season:'202601'})`. On INVALID_USER_TOKEN discard the stale token and check for new deliveries. On 403 stop the denied read. Retry expired codes from the last saved cursor. Back off on 429 or 502. Do not log credentials or payloads.

For older clients only, authorizeUrl(scopes,state) requires a registered redirectUri. GET /authorize opens the same universal editor. After an explicit save the exact registered callback receives state and a one-time code for the approved requested subset or error=access_denied. Verify state against the initiating session and confirm the redeemed NetID matches before linking. Yalies registers no callback and uses only the delivery stream. Avoid running two credential writers for the same app.

## Registry and student API

Configure product metadata in src/registry.ts and register API origins, exact callbacks, independent key hashes and explicit per-app endpoint lists in src/server.ts. A product can hold both roles. Endpoint IDs start with the provider ID. Use fixed local paths, user=true for personal data, a clear description, required query names and an optional TTL in seconds. Service endpoints still require the consumer allowlist. Add new scopes explicitly. Do not reuse IDs for broader permissions. YaleClubs is disabled pending verified routes. Logos in public/logos follow the [website imports](https://github.com/YaleComputerSociety/website/blob/main/src/content/site.ts).

| ID                    | Signed provider path                | Maximum cache seconds |
| --------------------- | ----------------------------------- | --------------------- |
| coursetable/friends   | /api/tether/friends                 | 900                   |
| coursetable/worksheet | /api/tether/worksheet?season=YYYYMM | 300                   |
| coursetable/wishlist  | /api/tether/wishlist                | 300                   |

Providers verify the Bearer assertion with sdk/assertion.ts, their expected audience and the exact path including query. Enforce application, subject and data privacy rules locally. Return JSON and use Cache-Control: no-store for data that must reflect immediate privacy changes. Otherwise provider changes can take up to the TTL to appear. The in-memory cache stores at most 256 entries of up to 256 KiB serialized each. Missing TTL disables caching. Tether grant changes invalidate affected reads immediately.

GET /api/me returns the typed Account view in src/web.ts with identity, first-use and legacy flags, products, offered endpoints, checked states and a session-bound revision. POST /api/grants requires the session cookie, exact Origin and X-Tether-Revision. Submit the full product list once, including disabled entries. All eight products are visible. Yalies and CourseTable use individual scopes. The other six store `["all"]` for All eligible permissions or `[]` for none. The server expands the choice only into currently registered eligible scopes on explicit save. Other products cannot read data from a display-only integration. To introduce granular options later, remove the grouped flag and migrate saved choices without widening them.

```json
{
  "products": [
    { "id": "yalies", "enabled": true, "scopes": [] },
    { "id": "coursetable", "enabled": true, "scopes": ["coursetable/friends"] },
    { "id": "yaleclubs", "enabled": true, "scopes": ["all"] },
    { "id": "yalemeals", "enabled": true, "scopes": ["all"] },
    { "id": "ymeets", "enabled": true, "scopes": ["all"] },
    { "id": "ylabs", "enabled": true, "scopes": ["all"] },
    { "id": "yaleims", "enabled": true, "scopes": ["all"] },
    { "id": "majoraudit", "enabled": true, "scopes": ["all"] }
  ]
}
```

Each scope must belong to its product. Disabled products must have empty scope arrays. The response is the updated Account. Reload on 409 and sign in on 401. POST /api/logout with the same headers ends the session. JSON failures carry an error code.

## Optional visual checks

With a fresh local demo and Playwright plus Chromium installed separately, run `node test/browser.cjs`. Set NODE_PATH to the directory containing the playwright package if installed externally. CHROMIUM_PATH optionally selects a Chromium executable. Set SCREENSHOTS to an existing directory to capture desktop and mobile views in both themes. This script changes only the local demo account. It runs separately from Bun tests.
