# Raya Drop

Limited-drop Raya modesty-wear store built with Node.js ESM, Express 5, EJS, vanilla JS, and PostgreSQL. It includes a public catalogue/checkout, a database-backed waiting room, atomic stock reservations, mock or FPX payment adapters, signed/idempotent webhooks, and an admin panel with product CRUD, order management, and CSV export.

## Quick start (Windows)

PowerShell blocks direct `npm`/`npx` in this environment; use `npm.cmd`.

1. Install dependencies:

   ```powershell
   npm.cmd install
   ```

2. Create `.env` from `.env.example`. At minimum set:

   ```env
   ADMIN_EMAIL=admin@raya.drop
   ADMIN_PASSWORD=ChangeMe-Raya-2026!
   PAYMENT_WEBHOOK_SECRET=replace-with-a-long-random-secret
   PAYMENT_PROVIDER=mock
   MOCK_PAYMENTS=true
   PUBLIC_BASE_URL=http://localhost:3000
   ```

   For local testing without a database server, set `USE_PGLITE=1`. PGlite is real PostgreSQL compiled to WASM and runs in memory; the test suite uses it. For production, use Neon/PostgreSQL through `DATABASE_URL` and set `USE_PGLITE=0`.

3. Apply migrations and seed demo data:

   ```powershell
   npm.cmd run db:migrate
   npm.cmd run db:seed
   ```

4. Start the app:

   ```powershell
   npm.cmd start
   ```

   Open `http://localhost:3000` for the store and `http://localhost:3000/admin` for the admin panel. The seeded admin credentials are the `ADMIN_EMAIL`/`ADMIN_PASSWORD` values above. Demo products, the `RAYA10` coupon, and store settings are created by the seed.

## Deployment (Docker/Compose)

This is a Node/Express server, not a static Cloudflare Pages site. Do not deploy it with `npx wrangler deploy`; Cloudflare Pages/Workers would need a rewrite (Workers runtime, Neon HTTP driver, R2/Queues, and no local filesystem/in-process jobs). Use a Node/Docker host (VPS, Fly, Railway, Render) or Docker Compose; Cloudflare can proxy the public domain in front of the Node host.

1. Create `.env` from `.env.example` and set production values:

   ```env
   NODE_ENV=production
   USE_PGLITE=0
   DATABASE_URL=<Neon pooled connection string with sslmode=require>
   PAYMENT_WEBHOOK_SECRET=<long random secret>
   ADMIN_EMAIL=<admin email>
   ADMIN_PASSWORD=<at least 12 characters>
   PUBLIC_BASE_URL=https://your-domain
   PAYMENT_PROVIDER=mock
   MOCK_PAYMENTS=true
   ```

   For real FPX, set `PAYMENT_PROVIDER` to `toyibpay` or `billplz`, provide the provider credentials, and set `MOCK_PAYMENTS=false`.

2. Deploy:

   ```powershell
   docker compose build
   docker compose run --rm app npm run db:migrate
   docker compose run --rm app npm run db:seed
   docker compose up -d
   docker compose logs -f app
   ```

   The image runs `npm run db:migrate` before starting. The seed also upserts the admin; set `SEED_DEMO=false` if you do not want demo products. The `uploads` volume persists at `/app/public/uploads`; back it up. Put TLS/reverse proxy in front (production cookies are Secure) and set `PUBLIC_BASE_URL` to the public HTTPS URL.

For Render/Fly/Railway, use the Dockerfile, mount a volume at `/app/public/uploads`, set the same environment variables, and run the migration/seed commands above. Do not run multiple app instances with the in-process jobs unless you move those jobs to an external scheduler.

## Tests

```powershell
npm.cmd test
```

The suite runs against PGlite and covers:

- catalogue, product page with active variants, and admin login
- admin product CRUD and variant family-set persistence
- coupon validation and discount calculation (`RAYA10`)
- checkout, mock paid webhook, duplicate webhook idempotency, and admin order detail rendering
- failed payment restocking
- expired reservation restocking and stale order cancellation
- oversell prevention with atomic stock checks and waiting-room admission
- invalid webhook signature rejection (401) and order CSV export

For a real PostgreSQL database, set `DATABASE_URL` and `USE_PGLITE=0`, run migrations/seed, and smoke-test the app; the automated suite currently uses PGlite.

## Configuration and flows

- **Orders/reservations:** checkout validates stock atomically, creates a `held` reservation, and starts a payment hold. Successful payment commits reservations; failed payments or expired holds release/restock stock. Duplicate webhooks are ignored via unique `(provider, idempotency_key)`.
- **Waiting room:** DB-backed entries with a 30-minute entry TTL, per-session rate limits, capacity admission via `FOR UPDATE SKIP LOCKED`, and a single-use token consumed by checkout. A sweeper admits waiting entries and releases expired holds/orders.
- **Payments:** `mock` is fully functional locally. `toyibpay` and `billplz` adapters are present, but real provider credentials, endpoints, headers, and payload shapes must be validated against the current provider documentation before production. FPX/bank settlement is not live-tested here.
- **Webhooks:** HMAC SHA-256 verification over the raw body, a raw-body router before JSON parsing, and idempotent event storage. If stock can no longer be resolved after a paid event, the order moves to `refund_pending` for manual/automated reconciliation.
- **Admin security:** admin sessions use hashed tokens and HttpOnly/Secure/SameSite cookies, bcrypt cost 12, CSRF protection, login rate limiting, and trusted-origin checks. Money is stored in integer sen internally, with prices as `NUMERIC(12,2)`.
- **Uploads:** admin image uploads are stored under `public/uploads` (gitignored) and served statically. Docker/Compose persists this at `/app/public/uploads` via the `uploads` volume; on other hosts use a persistent disk/volume or object storage.

## Known limitations

- The mock gateway is for local flow testing; it is not a real payment provider.
- PGlite is a local test/dev convenience, not a production database recommendation.
- No live FPX/banknet confirmation, email/SMS notifications, or real payment settlement has been tested.
- ToyyibPay/Billplz adapter field names and webhook headers must be confirmed against the providers' current APIs before enabling them.