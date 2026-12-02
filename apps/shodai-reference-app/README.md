# Shodai Reference App

Full-stack React/Nest/Mongo reference implementation for Shodai agreements. The app connects developer platform auth, Agreements API access, agreement lifecycle UX, wallet signing, local persistence, and webhook reconciliation in one deployable reference surface for custom deployments and open-source review.

It runs independently of internal services, keeps Shodai API keys server-side in the Nest backend, uses the workspace `@shodai-network/agreements-api-client`, and receives signed Shodai agreement transition webhooks at `/shodai/webhooks`.

## Requirements

- Node.js 20+ (Node 23 works locally but some tooling warns)
- pnpm 10.15.1+
- Docker, or MongoDB already running on `localhost:27017`
- Dynamic environment configured for `http://localhost:5184/agreements/`
- Real Shodai external API base URL and API key
- Shodai webhook subscription secret
- AWS SES credentials, region, and verified sender for notification email delivery

This reference app is intentionally self-contained: do not start any separate
`auth-api`, `agreements-api`, nginx, or local `external-api` stack for normal
local operation.

## Setup

Run these commands from the SDK repository root:

```sh
pnpm install
cp apps/shodai-reference-app/backend/.env.sample apps/shodai-reference-app/backend/.env
cp apps/shodai-reference-app/frontend/.env.sample apps/shodai-reference-app/frontend/.env
```

Fill both env files with real values before starting the app. Backend secrets
belong in `apps/shodai-reference-app/backend/.env`; only browser-safe `VITE_`
values belong in `apps/shodai-reference-app/frontend/.env`. Do not invent placeholder secrets for validation: runtime
startup fails closed when required Dynamic, external API, service auth,
frontend URL, webhook, or Mongo config is missing.

`EXTERNAL_API_BASE_URL` can use `https://test-api.shodai.network` for testnet
validation. `EXTERNAL_API_KEY` is required and is never defaulted; provide it
via your shell environment or `apps/shodai-reference-app/backend/.env`. To
obtain a key, open `https://developers.shodai.network/portal`, sign in with
Google, generate a testnet API key, and store it locally in
`apps/shodai-reference-app/backend/.env`.

For local CNS stack testing, set `EXTERNAL_API_BASE_URL` to your local
external-api URL, such as `http://localhost:4005`, and set
`ALLOW_LOCAL_EXTERNAL_API=true`. This opt-in is only for development and is
rejected when `NODE_ENV=production`.

Create a webhook subscription in the Shodai developer portal or API with the
delivery URL `https://<your-tunnel-host>/shodai/webhooks` and event types
`agreement.transitioned` and `agreement.notification.triggered`. Store the returned subscription secret in
`SHODAI_WEBHOOK_SECRET`. The backend verifies every delivery with the SDK
webhook helper before it reads the event payload.

The template catalog is vendored under `data/agreement-templates`. Notification
rules are loaded from `data/notification-templates` when present, or from
`NOTIFICATION_TEMPLATES_DIR` when overridden. At deploy time the backend attaches
the matching notification template to the external API request with each rule set
to the `external_webhook` channel. Shodai hosted services evaluate transition and
temporal notification rules, then send `agreement.notification.triggered`
webhooks back to this app. The reference backend owns final SES email delivery.

The frontend preview PDFs/images are under `frontend/public/template-assets`. The public SDK/API supports authored agreement JSON, but this reference app models an approved app catalog: draft creation sends a `templateId`, and the backend resolves the full agreement JSON from the vendored catalog.

An operator holding the service token can also create a draft from an agreement
that is not in the catalog. See "Agreements Outside The Catalog" in
`docs/deployment.md`.

Required backend environment keys are listed in `backend/.env.sample`. At a
minimum, local validation needs Mongo, `FRONTEND_BASE_URL`, Dynamic config,
`EXTERNAL_API_BASE_URL`, `EXTERNAL_API_KEY`, `SHODAI_WEBHOOK_SECRET`, and
`SERVICE_AUTH_TOKEN`.
Required frontend environment keys are listed in
`frontend/.env.sample`, including the Dynamic environment and chain/RPC values
used by wallet signing.

## MongoDB

The app expects a Mongo server on `mongodb://localhost:27017` and writes to
`MONGO_DB_NAME` (default local sample: `standalone_agreements`). You can use any
local Mongo installation or container as long as it listens on that host/port.
The reference app owns its Mongo collections; it does not read runtime state
from any other app database.

## Notifications

Agreement notifications use hosted Shodai rule evaluation and this app's email
delivery:

1. The reference backend includes an `external_webhook` notification template
   when deploying an agreement through the external API.
2. Hosted `notifications-api` evaluates immediate transition rules and temporal
   reminder rules.
3. External API delivers signed `agreement.notification.triggered` webhooks to
   `/shodai/webhooks`.
4. The reference backend sends the email through AWS SES and records delivery
   status in Mongo.

Set `AWS_REGION`, `SES_FROM_ADDRESS`, and AWS credentials supported by the AWS
SDK default provider chain. `SES_CONFIGURATION_SET` is optional. In SES sandbox
mode, recipients must be verified before real delivery succeeds.

For a zero-context walkthrough, see `docs/third-party-setup.md`.

## Run Locally

Use `localhost`, not `127.0.0.1`, so Dynamic auth works.

```sh
pnpm dev
```

Open `http://localhost:5184/agreements/`. Backend health is available at `http://localhost:4199/health`.
All vendored templates in `data/agreement-templates` are available to users by default. The dev start command also seeds the same IDs into `template_access` for environments that want an explicit persisted default list.

Stop the local dev stack with:

```sh
pnpm dev:stop
```

You can still run the services separately from the SDK repository root when debugging:

```sh
pnpm --filter shodai-reference-app backend:start
pnpm --filter shodai-reference-app frontend:dev:no-prepare
```

## Validation Commands

```sh
pnpm --filter shodai-reference-app backend:test
pnpm --filter shodai-reference-app backend:type-check
pnpm --filter shodai-reference-app frontend:type-check
pnpm --filter shodai-reference-app frontend:lint
pnpm --filter shodai-reference-app frontend:build
```

## External API

Deployment, state reads, input listing, and input submission use `@shodai-network/agreements-api-client` against `EXTERNAL_API_BASE_URL`. Runtime mock external API mode is test-only and must not be used for local or production-like validation.

## Webhooks

The backend exposes:

```text
POST /shodai/webhooks
```

The receiver requires the exact raw request body plus the Shodai signature
headers. After verification, `agreement.transitioned` deliveries are stored in
Mongo and acknowledged before processing. A background processor claims queued
events, reconciles current agreement state plus paged input history from the
Shodai external API into the local Mongo mirror, and sends SES emails for
`agreement.notification.triggered` events. The processor retries local race,
transient API, or transient SES failures with backoff, and records terminal stale
or dead-letter outcomes.
Duplicate deliveries update delivery metadata without starting parallel
reconciliation.

The reference frontend ships with no marketing telemetry enabled. To opt in for
your own deployment, set `VITE_MARKETING_TELEMETRY_ENABLED=true` with
`VITE_GA_MEASUREMENT_ID` and/or `VITE_HUBSPOT_PORTAL_ID` in
`apps/shodai-reference-app/frontend/.env`.

For local testing against hosted Shodai, expose backend port `4199` through a
public HTTPS tunnel. For example:

```sh
ngrok http 4199
```

or:

```sh
cloudflared tunnel --url http://localhost:4199
```

Configure the webhook subscription in Shodai to point at the tunnel host plus
the receiver path:

```text
https://<your-tunnel-host>/shodai/webhooks
```

Keep the tunnel URL stable while testing. If the URL changes, update the
subscription URL before expecting new deliveries. Validate the tunnel by loading
`https://<your-tunnel-host>/health`, then send a Shodai webhook test delivery
and confirm the backend accepts it before exercising agreement lifecycle events.

## Deployment

See `docs/deployment.md` for production-style serving, proxy, and environment notes.

## Migration

Import supported legacy export JSON with:

```sh
MONGO_URI=mongodb://localhost:27017 \
MONGO_DB_NAME=standalone_agreements \
LEGACY_EXPORT_DIR=/path/to/export \
node scripts/migrate-from-legacy-export.mjs --dry-run
```

Remove `--dry-run` to write after validation. The migration validates references before writes, preserves domain IDs, and records rollback-safe mapping summaries.

## Localhost Validation

Browser or agent validation should target `http://localhost:5184/agreements/`. Full local validation should cover login, template access, draft creation/reload, deploy through the real Shodai external API, and action submission.

## License

The source code in this repository is licensed under the Apache License 2.0. See `LICENSE` for details.

The Apache License does not grant rights to use any CNS Labs or Shodai names, logos, service marks, or trademarks except as required to describe the origin of this repository.
