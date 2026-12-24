# Recto pairing Worker

This optional Worker supports invitation links for two writers. The browsers try direct WebRTC first using [Cloudflare STUN](https://developers.cloudflare.com/realtime/turn/). Manual pairing works without this Worker. TURN is off by default, both for cost control and so a direct session never needs relay credentials.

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

1. Review [wrangler.toml](./wrangler.toml). Set `RECTO_URL` to the site base URL with a trailing slash. Use [proxied DNS and a Worker route](https://developers.cloudflare.com/workers/configuration/routing/routes/#matching-behavior) with WebSockets enabled. Keep the trailing `*` in the `api/pair*` route to match query strings. The Worker only accepts the exact `api/pair` path under the deployment directory. Reserve that prefix for pairing and keep the GitHub OAuth callback separate. Self-hosted installations should also check both pages' WebSocket content security policies.
2. Verify the Cloudflare account, zone and [rate limit namespace](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/). Use a namespace ID reserved for this service. Run `pnpm check` and the dry run above. The first deployment creates two SQLite-backed Durable Object classes. Deploy this Worker separately from Pages and GitHub sign-in.
3. From `workers/pairing`, run `npx wrangler@4 deploy` when ready to publish. Verify a direct session before enabling TURN. The Worker accepts at most one host and one guest per room. It forwards opaque signaling frames and closes unfinished rooms after ten minutes. It has no document API.

## Enable an encrypted relay

1. Obtain a dedicated [Cloudflare Realtime TURN key](https://developers.cloudflare.com/realtime/turn/generate-credentials/). Set the key ID and secret through the [Worker secret prompts](https://developers.cloudflare.com/workers/configuration/secrets/) from `workers/pairing`. Each command deploys a new version. Keep keys out of Git, Vite variables, shell arguments and logs.

   ```sh
   npx wrangler@4 secret put TURN_KEY_ID
   npx wrangler@4 secret put TURN_KEY_API_TOKEN
   ```

2. Review [Realtime costs](https://developers.cloudflare.com/realtime/pricing/) and set usage alerts. Change `TURN_DAILY_LIMIT` to an even positive number of individual credentials per UTC day and redeploy. For example, `"20"` allows up to ten pair grants including renewals. Two consenting sockets can belong to one person. Origin checks and per-IP admission limits do not establish identity.
3. Test with UDP blocked. Declining on either side must yield no grants. Accept on both sides and check the selected local relay candidate in each browser for TLS on TCP port 443 or 5349. Only these two Cloudflare `turns:` URLs are allowed. Each writer receives an independent two-hour grant. See the [network release tests](../../COLLABORATION.md#delivery-plan-and-release-tests).

The shared quota object stores only the UTC day and aggregate count. It reserves both grants before calling Cloudflare. Failed attempts consume the reservation to bound retries. Missing keys, a zero limit, exhausted quota or a quota failure prevent new grants. Restore `TURN_DAILY_LIMIT = "0"` and redeploy to stop issuing credentials. Previously issued credentials may remain usable until expiry. Grants can carry varying amounts of traffic, so track relay bandwidth separately. Keep request queries, message bodies, authentication headers and credentials out of diagnostics and edge logs.
