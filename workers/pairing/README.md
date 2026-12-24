# Recto pairing Worker

This optional Worker pairs the host with one guest per invitation. An eight-person draft uses seven independent rooms. The host browser forwards edits and presence across those connections. The browsers try direct WebRTC first using [Cloudflare STUN](https://developers.cloudflare.com/realtime/turn/). Manual pairing works without this Worker. Direct sessions use no TURN credentials. The production relay allows 20 individual credentials per UTC day and requires a Turnstile check from each writer.

## Test locally

Run these checks at the repository root. The tests use simulated sockets and stub the Cloudflare credential API.

```sh
pnpm exec tsc -p workers/pairing
pnpm exec vitest run workers/pairing
npx wrangler@4 deploy --dry-run --config workers/pairing/wrangler.toml
```

For a real local WebSocket connection, start [Wrangler](https://developers.cloudflare.com/workers/wrangler/commands/workers/) in one terminal and Vite in another. Keep the two host values and the Vite origin identical.

```sh
npx wrangler@4 dev --local --config workers/pairing/wrangler.toml --ip 127.0.0.1 --port 8789 --host 127.0.0.1:4217 --upstream-protocol http --var RECTO_URL:http://127.0.0.1:4217/
```

```sh
RECTO_LOCAL_PAIRING=1 pnpm --filter @recto/web exec vite --host 127.0.0.1 --port 4217 --strictPort
```

Use two browser profiles at `http://127.0.0.1:4217/` and a disposable document. Open the host's invitation in the other profile, approve and verify the connection. Stop Wrangler after pairing and check that edits still arrive. A subsequent reconnect needs signaling again. Local simulation can make real outbound requests, so leave production credentials out of local tests.

## Deploy invitation links

1. Review [wrangler.toml](./wrangler.toml). Set `RECTO_URL` to the site base URL with a trailing slash. Use [proxied DNS and a Worker route](https://developers.cloudflare.com/workers/configuration/routing/routes/#matching-behavior) with WebSockets enabled. Keep the trailing `*` in the `api/pair*` route to match query strings. WebSockets use the exact `api/pair` path under the deployment directory. The same Worker serves the verification frame at `api/pair/verify`. Reserve that prefix for pairing and keep the GitHub OAuth callback separate. Self-hosted installations should also check both pages' WebSocket content security policies.
2. Verify the Cloudflare account, zone and [rate limit namespace](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/). Use a namespace ID reserved for this service. Run `pnpm check` and the dry run above. The first deployment creates two SQLite-backed Durable Object classes. Deploy this Worker separately from Pages and GitHub sign-in.
3. From `workers/pairing`, run `npx wrangler@4 deploy` when ready to publish. For a new deployment, start with `TURN_DAILY_LIMIT = "0"` and verify a direct session before enabling TURN. The Worker accepts at most one host and one guest per room. It forwards opaque signaling frames and closes unfinished rooms after ten minutes. It has no document API.

## Enable an encrypted relay

1. Obtain a dedicated [Cloudflare Realtime TURN key](https://developers.cloudflare.com/realtime/turn/generate-credentials/). Set the key ID and secret through the [Worker secret prompts](https://developers.cloudflare.com/workers/configuration/secrets/) from `workers/pairing`. Each command deploys a new version. Keep keys out of Git, Vite variables, shell arguments and logs.

   ```sh
   npx wrangler@4 secret put TURN_KEY_ID
   npx wrangler@4 secret put TURN_KEY_API_TOKEN
   ```

2. Register a managed [Turnstile widget](https://developers.cloudflare.com/turnstile/additional-configuration/hostname-management/) on your exact hostname. Put its public sitekey in `TURNSTILE_SITE_KEY` and store the matching secret with `npx wrangler@4 secret put TURNSTILE_SECRET`. The checked-in sitekey belongs to recto.md. The Worker verifies the hostname derived from `RECTO_URL` exactly, including rejecting subdomains. It checks the `relay` action and a separate one-use challenge for each socket. An absent, expired, wrong or reused proof prevents issuance. No external challenge script runs on the editor pages.
3. Review [Realtime costs](https://developers.cloudflare.com/realtime/pricing/) and set usage alerts. Set `TURN_DAILY_LIMIT` and redeploy. The configured `"20"` permits up to ten pair grants including renewals per UTC day. Two consenting sockets can belong to one person. Origin checks and per-IP admission limits do not establish identity.
4. Test with UDP blocked. Declining on either side must yield no grants. Accept and verify on both sides and check the selected local relay candidate in each browser for TLS on TCP port 443 or 5349. Only these two Cloudflare `turns:` URLs are allowed. Each writer receives an independent two-hour grant. See the [network release tests](../../COLLABORATION.md#delivery-plan-and-release-tests).

Seven simultaneous relayed guest connections use 14 credentials, leaving six of a fresh daily allowance for other connections or renewals. Direct connections consume none.

The shared quota object stores only the UTC day and aggregate count. It reserves both grants before calling Cloudflare. Failed attempts consume the reservation to bound retries. Missing keys, a zero limit, exhausted quota or a quota failure prevent new grants. Restore `TURN_DAILY_LIMIT = "0"` and redeploy to stop issuing credentials. Previously issued credentials can be copied to another client and used for up to two hours. See [revoking credentials](https://developers.cloudflare.com/realtime/turn/generate-credentials/#revoke-credentials). Grants can carry varying amounts of traffic, so track relay bandwidth separately. Keep request queries, message bodies, authentication headers and credentials out of diagnostics and edge logs.
