# Routiq Backend — Portfolio Case Study

**A multi-vendor marketplace API for Nigeria: checkout, payments, escrow, logistics, KYB onboarding, and a permissioned admin console — built on Express 5, Mongoose, and Zod.**

| | |
|---|---|
| **Role** | Solo design and implementation (schema, API, services, tests) |
| **Stack** | Node.js · TypeScript · Express 5 · Mongoose 9 · MongoDB · Zod 4 · Vitest |
| **Integrations** | Paystack (payments/refunds) · Shipbubble (delivery rates and tracking) · Cloudinary (uploads) · Nodemailer (transactional email) · Google OAuth |
| **Scale of code** | 36,620 lines of TypeScript across 428 files under `src/` |
| **Surface** | 25 Mongoose models · 28 route modules · ~196 route registrations · 23 controller areas |
| **Tests** | 63 Vitest files, ~550 test cases, all runnable with no database |
| **Repo** | `github.com:samuelkime267/routiq-backend` |

---

## At a glance

- A **backend-owned pricing engine** computes every order total. The client may render a quote, but it can never submit a price. Checkout is blocked if the client's expected total no longer matches the server's.
- **Multi-vendor checkout** splits one cart into per-store orders under a single master order, reserves stock transactionally, and rolls back partial failures.
- **Idempotency is a first-class concern** at three layers: checkout intent keys, payment application, and provider webhooks. Replaying a request never double-charges or double-credits.
- **Escrow** holds vendor proceeds against a two-day inspection window and an unresolved-dispute lock, with a secret-guarded sweep job for scheduled release.
- **Withdrawals** derive the available balance from the ledger — not a stored counter — and serialise concurrent requests with a short-lived lease.
- **Admin access control** is a runtime permission registry (31 permissions, five built-in roles, custom roles), with privilege-escalation guards and an append-only audit log.
- **KYB PII** (NIN, BVN, settlement account) is encrypted at rest with AES-256-GCM and masked on read unless the caller holds the right permission.
- **~550 tests** cover the money paths, state machines, and webhook verification; they run in-process with injected time and `fetch`, so `npm test` needs no MongoDB.

---

## 1. The problem

A Nigerian marketplace is not a CRUD app with a cart bolted on. The hard parts are all consequences of money moving between three parties — customer, vendor, and platform — across an unreliable network and a payment provider that can call you twice.

Concretely, the system had to answer:

1. **Who owns the number?** If the browser sends `total: 12000`, what stops it sending `total: 200`? Pricing has to be recomputed server-side from product, quantity, and live delivery rates.
2. **What happens when a request is retried?** Mobile networks retry. Payment webhooks retry. A customer double-taps "Pay". Every one of those must be safe.
3. **How do you split one cart across several vendors** without creating orphaned orders, oversold stock, or a payment that references a half-written basket?
4. **When is a vendor actually allowed to be paid?** Not when the customer pays — after delivery, after an inspection window, and only if there is no open dispute.
5. **How do you let staff operate the marketplace** without giving everyone the keys to payouts, KYB records, and refunds?
6. **How do you handle sensitive Nigerian identity data** (NIN, BVN, bank accounts) in a way that is defensible before a security review?

The rest of this document is how I answered each one, and why I chose the approach I did over the obvious alternatives.

---

## 2. What shipped

### Commerce

- Catalogue with vendor-owned stores, categories, search, featured/popular/recommended shelves, and a moderation queue separate from publication state.
- Cart, saved addresses, checkout quotes, order placement, order history, tracking, cancellation, and disputes.
- Multi-vendor order grouping under a master order number, with per-store sub-orders and per-store delivery selection.

### Money

- Paystack initialisation, verification, and refunds.
- A payment ledger with a stored `platformFee` snapshot per payment (7.5% commission).
- Escrow per order: `held → released | refunded`, driven by delivery and an inspection window.
- Vendor wallet, bank accounts, withdrawal requests, and an admin approval workflow.
- Financial dashboards, transaction history, reconciliation, and payout reporting.

### Logistics

- Delivery quoting through Shipbubble live rates, with per-store options.
- Shipment creation, courier assignment, and status sync.
- Signed Shipbubble webhooks with a replay ledger and a deliberate refusal to invent statuses the provider has not documented.

### Identity and access

- Customer, vendor, and admin registration and login, email verification, password reset, Google OAuth.
- Access/refresh JWT pair with rotation and a denylist.
- Per-account login lockout in addition to IP rate limiting.
- Admin invitation flow, runtime role registry, permission grants/revocations, and audit logging.

### Stores and KYB

- Seven-step store onboarding with Nigerian KYB validation (CAC, TIN, SCUML, NIN/BVN, bank account).
- Document and image uploads through Cloudinary.
- Admin review workflow: approve, reject, request information, suspend, reactivate.
- Encrypted PII at rest plus masked reads and audited reveals.

---

## 3. Architecture

### Request lifecycle

```
client
  │
  ▼
requestLogger        assigns X-Request-Id, logs method/path/status/duration,
  │                  redacts sensitive keys before truncation
  ▼
globalRateLimiter    broad per-IP ceiling
  │
  ▼
helmet               security headers (CSP off for the API; OAuth popup sets its own)
  │
  ▼
cors                 allow-list of the three app hosts + configured origins
  │
  ▼
express.json         keeps a raw Body copy for webhook HMAC verification
  │
  ▼
cookieParser
  │
  ▼
route module         /api/v1/<area>
  │
  ├─ isAuthenticated     verifies Bearer JWT, pins HS256, checks token version
  ├─ authorizeRoles      coarse role gate
  ├─ requireAdmin        admin-specific gate
  ├─ requirePermission   fine-grained permission gate
  ├─ rateLimit(...)      per-endpoint bucket
  ├─ validator           Zod parse; replaces req.body with typed data
  ▼
controller           one function per file, re-exported through a barrel
  │
  ▼
service              business rules, transactions, state machines
  │
  ▼
model                Mongoose schema + invariants
  │
  ▼
errorMiddleware      normalises every failure into one JSON contract
```

Two details matter here:

- **`requestLogger` runs before everything**, so a request rejected by CORS or the body parser still gets an id and a log line. Debugging a 413 or a CORS failure without that is guesswork.
- **`express.json` captures the raw body** before parsing. Webhook signatures are computed over the exact bytes the provider sent, so re-serialising `req.body` would break verification.

### Layering

The codebase follows controller → service → model, with a few deliberate rules:

- **Controllers are thin.** One exported function per file, re-exported through `controllers/<area>/index.ts`. They parse nothing (validators did that), authorise nothing (middleware did that), and delegate the decision to a service.
- **Services own the rules.** `services/checkout`, `services/payments`, `services/escrow`, `services/vendorPortal`, `services/orders`, `services/disputes` each expose pure decision functions plus the orchestrating function. The pure functions are what the tests exercise.
- **Models own the invariants.** Status enums, required fields, indexes, and encryption getters/setters live in the schema, so no service can write a shape the rest of the system cannot read.

This matters for testability: the escrow release decision (`checkEscrowRelease`) is a pure function of `{ escrow, order, hasOpenDispute, now, force }`. The sweep job and the admin manual-release endpoint call the *same* function, so they cannot drift.

---

## 4. The money model

This is the part of the system I would most want a reviewer to read, because it is where "looks fine" and "is correct" diverge.

### 4.1 Prices are recomputed, never trusted

`services/checkout/quote.ts` builds a `CheckoutQuote` from item ids, quantities, the customer's address, and delivery selections. It:

- looks up each product and its store,
- rejects unavailable or unpublished products,
- computes line totals from the **stored** price,
- fetches per-store delivery options,
- applies the platform fee rule,
- returns a **fingerprint** of the quote.

The client can display that quote. On placement, `services/checkout/place.ts` recomputes the quote and compares its fingerprint (and an optional `expectedTotal`) against what the client submitted. A mismatch returns `kind: "price_changed"` with the fresh quote — it does **not** silently charge the new amount. The customer re-confirms.

**Why not trust the client?** Because every e-commerce fraud class starts with a client-supplied price. Recomputing costs one extra query pass and removes the entire class.

**Why return `price_changed` instead of erroring?** Because the honest case — a vendor changed a price between quote and pay — is common. Surfacing the new total is better UX than a dead end.

### 4.2 Multi-vendor checkout is a transaction, not a loop

One cart can contain items from several stores. Placing it must produce:

- one **master order** number for the customer,
- one **order per store** (so each vendor sees only their own items),
- stock reservations per product,
- a single payment for the combined total.

`place.ts` acquires a **checkout intent** keyed by an idempotency key. If the same key arrives again, it resumes the existing intent instead of creating a second basket. Stock is reserved with conditional updates; if any reservation fails, the already-reserved lines are released. The intent records enough state that a retry after a partial failure can finish rather than duplicate.

**Alternative considered:** a MongoDB multi-document transaction. It is the obvious answer, and I use transactions where they fit, but a checkout spans stock, orders, payment initialisation, and an external provider call. Wrapping a network call in a transaction holds locks for the duration of a third-party request. The intent + compensating-release approach keeps the lock window short and makes the failure mode explicit.

### 4.3 Payment application is idempotent

`services/payments/apply.ts` is the only place a payment becomes `successful`. It:

- matches the payment record to the order group,
- only ever receives a payment that has already passed the amount and currency check in the webhook/verify layer (`checkPaymentAmount`),
- upserts the escrow row with `amountHeld = vendorAmount`,
- marks the orders paid,
- records the stored `platformFee`,
- is safe to call repeatedly.

This matters because Paystack's verify endpoint, the webhook, and the client's "I paid" callback can all arrive in any order. They all funnel into the same idempotent function.

### 4.4 Escrow is a state machine with a clock

`models/escrow.model.ts` holds `held`, `released`, `refunded`. `services/escrow/release.ts` defines:

- `ESCROW_INSPECTION_WINDOW_MS = 2 days`
- `checkEscrowRelease(...)` returning `{ releasable, dueAt, blockedBy }` with block reasons: `not_held`, `no_order`, `not_delivered`, `missing_delivery_time`, `window_open`, `open_dispute`.

Release happens through three paths that all share the decision function:

1. **Lazy sweep** on a read (throttled to once a minute per process).
2. **Scheduled sweep** via `POST /api/v1/internal/jobs/escrow-sweep`, guarded by `x-internal-secret` and returning 503 when the secret is unset.
3. **Admin manual release**, which may `force` past the timer but **never** past an open dispute.

That last rule is the important one: settling a dispute is an explicit administrative act, not a side effect of moving money. `force` skips `not_delivered` and `window_open`; it does not skip `open_dispute`.

### 4.5 Withdrawals derive the balance from the ledger

`services/vendorPortal/withdrawals.ts` does not trust a stored `availableBalance`. It computes:

```
available = sum(released escrow) − sum(open or paid withdrawals)
```

The stored `VendorWallet` totals are diagnostic snapshots, refreshed on each request. To stop two concurrent requests from both seeing the same balance:

- the request acquires a **lease** (`lockOwner`, `lockExpiresAt`, 15s TTL),
- reads the ledger,
- validates the amount against the derived balance,
- inserts the withdrawal,
- releases the lease.

The withdrawal stores a **snapshot of the bank details** at request time. If the vendor later edits their bank account, the payout still references the account that was approved.

**Alternative considered:** a Redis distributed lock. It is the right tool at scale, but it adds an operational dependency for a lock that is held for milliseconds. A conditional Mongo update on a single document is atomic and needs nothing extra. The interface is written so a shared store could replace it without touching callers.

### 4.6 Refunds are safe to call twice

`services/payments/refunds.ts` and `services/escrow/refund.ts` treat a second refund as a no-op (`already_refunded`) rather than an error. A released escrow can still be refunded if a dispute is upheld after the money moved; the vendor ledger then reflects the lower released total.

---

## 5. Key design decisions

| Decision | Alternative | Why this one |
|---|---|---|
| Backend recomputes every total | Trust client total + validate range | Removes the entire price-tampering class; one extra query pass is cheap |
| Checkout intent + compensating release | One long Mongo transaction across the provider call | Keeps lock windows short; makes partial failure explicit and resumable |
| Shared idempotent `applyPaymentSuccess` | Separate logic in verify/webhook/client paths | Three arrival orders, one code path; no drift |
| Escrow release as a pure decision function | Inline checks in sweep and admin endpoints | Sweep and manual release cannot disagree |
| Ledger-derived withdrawal balance | Stored `availableBalance` counter | A counter can drift; the ledger cannot lie about what was paid |
| Mongo lease for withdrawal concurrency | Redis lock | Atomic single-document update, no new infra, swappable later |
| Runtime permission registry | Hard-coded role checks | Custom roles without a deploy; synchronous guards, no DB hit per request |
| Field-level AES-256-GCM for PII | Encrypt the whole database / rely on disk encryption | Protects against a leaked dump or over-broad query; keeps masking and auditing possible |
| Separate order / payment / shipment states | One mega-status | Each state has a different owner and clock; collapsing them loses real information |
| Zod at the boundary, typed services inside | Validate in services | One validation point; services receive typed data and stay testable |

### 5.1 Why a runtime permission registry?

The obvious implementation is `if (user.role === "admin")`. It fails the moment the business wants a "Finance Officer" who can see payouts but not products, or a "Support Agent" who can read orders but not refund them.

`config/permissions.ts` defines 31 permissions and five built-in roles: `SUPER_ADMIN`, `OPERATIONS_ADMIN`, `FINANCE_ADMIN`, `SUPPORT_ADMIN`, and `CATALOG_ADMIN`. Persisted custom roles are loaded into the in-memory registry at startup by `initializeAdminRoles()`, so `requirePermission("escrow.release")` is a synchronous set lookup, not a database round-trip.

Two guards keep this from becoming a privilege-escalation hole:

- `utils/adminAccess.ts` prevents assigning `SUPER_ADMIN`, prevents granting permissions the actor does not hold, and blocks removing the last Super Admin.
- `SUPER_ADMIN` is always forced to the full permission set, so a bad edit to its stored permissions cannot lock the platform out.

### 5.2 Why encrypt PII at the field level?

Nigerian KYB requires NIN, BVN, and settlement account details. Storing them plaintext means anyone with a database snapshot — a backup, a support export, a compromised read replica — has identity data.

`lib/crypto/fieldEncryption.ts` seals values with AES-256-GCM into a self-describing string:

```
enc:v1:<iv base64>:<auth tag base64>:<ciphertext base64>
```

The prefix lets the schema getter recognise already-encrypted values (so re-saving does not double-encrypt) and lets legacy plaintext rows keep working until rewritten. GCM authenticates the ciphertext, so a tampered record fails to decrypt rather than returning attacker-controlled data.

On read, `services/store/pii.ts` masks the values unless the caller holds `stores.manage`. A reveal is written to the audit log. This is the difference between "we encrypt at rest" and "we encrypt at rest and can prove who looked".

### 5.3 Why webhook verification looks the way it does

Paystack and Shipbubble sign the **raw request bytes**. Express's JSON parser destroys those bytes, so `app.ts` keeps a `rawBody` copy before parsing. `services/payments/webhook.ts` then:

1. verifies the HMAC over `rawBody`,
2. inserts a `ProviderWebhookEvent` row keyed by the provider event id — a unique index turns a replay into a duplicate-key no-op,
3. checks amount and currency against the stored payment,
4. applies the payment through the idempotent path.

Shipbubble uses HMAC-SHA512 with the API key. Its status map is deliberately **partial**: unknown provider statuses return `null`, and the sync service records the raw value without inventing an internal state. Mapping an unknown status to "delivered" would release escrow on a guess.

---

## 6. API and error contracts

### Success

```json
{ "success": true, "message": "...", "data": { ... } }
```

Collections add a `pagination` block:

```json
{
  "success": true,
  "data": { "items": [] },
  "pagination": { "page": 1, "limit": 20, "total": 137, "pages": 7 }
}
```

### Failure

```json
{ "success": false, "message": "Human-readable summary" }
```

### Validation failure — HTTP 422

```json
{
  "success": false,
  "error": "ValidationErrors",
  "errors": [{ "field": "email", "message": "Enter a valid email address" }]
}
```

The frontend's `ApiError` parses that `errors` array into `fieldErrors`, which is why form errors land on the right input without per-form error mapping. One contract, two consumers.

### Consistent verbs and paths

- `GET` collections are server-paginated with `page`, `limit`, `search`, `sortBy`, `sortOrder` and return `pagination`.
- Admin resources are permission-gated per route, not per controller branch.
- The error middleware is registered last and is the only place that formats failures.

---

## 7. Data invariants

The system is only correct if these hold. They are enforced at the model or service layer, not by convention.

| Invariant | Where it lives |
|---|---|
| Money is whole Naira integers | `config/marketplace.ts`, schema `min` validators |
| Commission is rounded once, at payment creation | `platformFeeFor`, stored on `Payment` |
| A provider confirmation with a mismatched amount or currency is rejected before it can apply | `services/payments/webhook.ts`, `services/payments/verify.ts` (`checkPaymentAmount`) |
| Escrow `amountHeld` equals the vendor share, never the gross | `services/payments/apply.ts` |
| An open dispute always blocks release | `checkEscrowRelease` |
| A withdrawal cannot exceed the ledger-derived balance | `services/vendorPortal/withdrawals.ts` |
| A withdrawal stores the bank details it was approved against | `Withdrawal.bankSnapshot` |
| Product moderation and publication are independent | `models/product.model.ts` |
| Order, payment, and shipment states are independent | `models/order.model.ts`, `payment.model.ts`, `shipment.model.ts` |
| Audit rows are append-only | no update/delete controller exists |
| Custom roles resolve only after the registry loads | `initializeAdminRoles()` on startup |

The separation of moderation and publication is worth calling out because it is a product decision encoded in the schema: approval means "this listing passed review", not "the vendor wants it visible". A vendor can have an approved product that is unpublished, and the marketplace must not show it.

---

## 8. Security posture

I treat security as a set of specific, testable properties rather than a checklist.

### Authentication

- HS256 pinned on verify, which prevents `alg` confusion.
- Access and refresh tokens carry `type` and `ver`; bumping `User.tokenVersion` revokes every token minted before it (password reset, role change, suspension).
- Refresh tokens are hashed before storage, rotated on every use, and the presented token is denylisted.
- The refresh cookie is `httpOnly`, `SameSite=Lax`, `Secure` in production, and scoped to `/api/v1/auth`.
- Login always performs a bcrypt comparison, even for unknown emails, so response timing does not reveal account existence.
- Per-account lockout after 5 failures for 15 minutes, on top of IP rate limiting.

### Authorisation

- `isAuthenticated` → `authorizeRoles` → `requireAdmin` → `requirePermission`, in that order.
- Permissions, never role-name comparisons, decide feature access.
- Store reads and updates require `stores.view` / `stores.manage`; PII reveal is separately audited.
- Privilege-escalation guards in `utils/adminAccess.ts`.

### Input and output

- Zod at the boundary; unknown fields are stripped.
- `sanitize-html` for vendor-authored rich text.
- Uploads are limited to 10MB and JPEG/PNG/WebP/PDF; Cloudinary credentials missing means 503, not an open bucket.
- Error messages are normalised so internal details and provider responses do not leak.

### Operational

- `helmet` security headers.
- CORS allow-list with credentials, development hosts gated by `NODE_ENV`.
- `Cache-Control: no-store` on auth routes.
- `trust proxy` only when `TRUST_PROXY` says a proxy exists, so `X-Forwarded-For` cannot be spoofed by default.
- Rate limiting on global and sensitive endpoints; login lockout complements it.
- Structured logs with sensitive-key redaction before truncation.
- Internal jobs require a shared secret and are idempotent.

### Honest note

`SECURITY_AUDIT.md` in the workspace is a snapshot from 2026-12-03. Several findings in it (default JWT secret, refresh lifecycle, missing rate limiting, store permission gaps, unencrypted PII) are addressed in the current code; the less severe items are tracked rather than claimed as done. I include the audit because the ability to find and fix your own vulnerabilities is part of the job.

---

## 9. Testing

The backend has **63 Vitest files with ~550 cases**, and they run without MongoDB.

That is a deliberate constraint. A test suite that needs a live database is a suite people stop running. Instead:

- **Services are tested directly.** `checkEscrowRelease`, `applyPaymentSuccess`, the quote builder, the withdrawal balance, and the product/store state machines are pure or near-pure functions.
- **Time is injected.** Inspection windows and lockouts are tested by passing `now`, not by waiting.
- **`fetch` is injected.** Paystack and Shipbubble clients accept a fetch implementation, so verification and error mapping are tested without network calls.
- **Webhook signatures are computed in-test** over a known raw body, so a regression in HMAC handling fails immediately.
- **Controllers are tested through their service seams**, with mocked models where the branch is about request handling rather than business rules.

What is *not* covered: end-to-end HTTP tests against a real Mongo instance, and load/performance testing. I would add a small integration suite against an ephemeral Mongo before calling this production-hardened.

Run them with:

```bash
cd backend
npm test          # vitest run
npm run test:watch
```

---

## 10. Operability

- **Structured logging.** One JSON line per entry to console and daily files under `logs/` (`app-YYYY-MM-DD.log`, `error-YYYY-MM-DD.log`). `requestLogger` assigns `X-Request-Id` and logs method, path, status, duration, user, IP, and a redacted body/query preview. 4xx and slow requests (default ≥2s) log as warnings; 5xx as errors.
- **Redaction before truncation.** Passwords, tokens, OTPs, NIN/BVN, and card data are redacted *before* any preview is truncated, so a long token cannot leak its tail.
- **Configurable retention.** `LOG_LEVEL`, `LOG_TO_FILE`, `LOG_DIR`, `LOG_RETENTION_DAYS`, `LOG_SLOW_REQUEST_MS`. Tests never write files.
- **Graceful failure.** Unhandled rejections are logged; uncaught exceptions log and exit non-zero so the process manager restarts a genuinely broken process.
- **Startup ordering.** The server connects to Mongo, loads the admin-role registry, then listens. Custom roles work on the first request.
- **Health of integrations.** Paystack, Cloudinary, SMTP, and Shipbubble each degrade explicitly (503 or a documented fallback) rather than throwing at boot.

---

## 11. Trade-offs and limitations

I would rather state these than have a reviewer find them.

1. **Rate limiting is in-process.** Fixed-window counters in a `Map`, capped at 20,000 keys, with a documented note that multi-instance deployments need Redis. Correct for one instance; not correct for a fleet.
2. **No distributed lock.** The withdrawal lease is a Mongo document lease. It is atomic and dependency-free, but a Redis lock would be more appropriate at high write concurrency.
3. **The escrow sweep is externally scheduled.** The internal endpoint is idempotent and secret-guarded, and a lazy sweep runs on reads, but there is no in-process cron. That is intentional (the platform should not depend on a single process staying up), but it means release timing depends on the scheduler being configured.
4. **Bank-account name resolution is not integrated.** A new vendor bank account is created as `verificationStatus: "pending"` and needs admin approval. That is honest, but it is manual work.
5. **KYB PII has no key rotation story yet.** AES-256-GCM with a single configured key is a real improvement over plaintext, but a production system needs envelope encryption and a rotation plan.
6. **No integration or load tests.** The unit suite is strong on business rules; the HTTP/database layer is covered by types and manual testing.
7. **Some legacy aliases remain.** `/api/v1/admin/admins` and `/api/v1/admins` both exist for compatibility. They should converge.
8. **The audit log is append-only but not immutable at the storage layer.** Application code exposes no update/delete, but a database operator could still alter rows. True immutability needs an append-only store or hash chaining.
9. **Commission changes are reference-only.** Changing the platform rate does not rewrite historical payments, by design — but it means reporting must always read the stored `platformFee`, not the current rate.

---

## 12. What this demonstrates

For a hiring manager, the signal is not "knows Express". It is:

- **Money correctness under failure.** Idempotency at checkout, payment application, and webhooks; compensating rollback; ledger-derived balances; escrow gated by a clock and a dispute lock.
- **Security as design, not patchwork.** Token versioning, refresh rotation, pinned algorithms, timing-safe login, permission registry, escalation guards, field-level encryption, audited PII reveals.
- **Domain modelling.** Separate state machines for order, payment, shipment, escrow, dispute, and withdrawal, each with an explicit legal-transition table.
- **Testability by construction.** Pure decision functions, injected time and `fetch`, ~550 cases with no database.
- **Operational empathy.** Request ids, redaction before truncation, explicit degradation when integrations are unconfigured, startup ordering that makes custom roles work immediately.
- **Honest scope.** A written list of what is not done, and why.

If you only read one file, read `services/checkout/place.ts` and `services/escrow/release.ts`. They are where the product's promises become code.

---

## 13. Running it locally

```bash
cd backend
npm install

# Required: MONGODB_URI, JWT_SECRET, HASH_SECRET
# Optional integrations: PAYSTACK_*, SHIPBUBBLE_*, CLOUDINARY_*, SMTP_*, GOOGLE_*
cp .env.example .env

npm run dev            # ts-node-dev, transpile-only, port 2607
npx tsc --noEmit       # separate typecheck
npm test               # Vitest, no database required
npm run build          # tsc -> dist/
npm start              # node -r tsconfig-paths/register dist/app.js

npm run seed:admin     # bootstrap the first admin from ADMIN_EMAIL + ADMIN_PASSWORD
npm run simulate:shipbubble -- list   # signed Shipbubble webhook simulator
```

The API base URL is `http://localhost:2607/api/v1`.

---

## 14. Repo map

```
backend/
├─ src/
│  ├─ app.ts                  entry point: middleware order, route mounts, startup
│  ├─ config/                 env, db, permissions, Nigeria rules, marketplace money rules
│  ├─ models/                 25 Mongoose schemas + state enums
│  ├─ routes/                 28 route modules (~196 registrations)
│  ├─ controllers/            23 areas, one function per file, barrel-exported
│  ├─ validators/             Zod schemas + parse middleware
│  ├─ middleware/             auth, roles, permissions, rate limit, upload, error, logging
│  ├─ services/
│  │  ├─ checkout/            quote + idempotent multi-vendor placement
│  │  ├─ payments/            Paystack, verify, webhook ledger, apply, refunds
│  │  ├─ escrow/              release decision, sweep, refund
│  │  ├─ vendorPortal/        orders, withdrawals, bank accounts, ledger
│  │  ├─ orders/              customer queries, grouping, status derivation, timeline
│  │  ├─ disputes/            eligibility, evidence, resolution
│  │  ├─ shipments/           creation, status mapping, sync
│  │  ├─ store/               KYB workflow, history, PII masking
│  │  ├─ products/            moderation workflow
│  │  ├─ adminRoles/          runtime role registry
│  │  └─ dashboard/           metric definitions and queries
│  ├─ lib/                    logger, audit, activity, crypto, mail, cloudinary
│  └─ utils/                  errors, JWT, hashing, admin guards, formatters
├─ tests/                     63 Vitest files, ~550 cases
└─ PORTFOLIO.md               this document
```

---

*This case study describes the system as built. Where the implementation has a known gap, the gap is listed in section 11 rather than omitted.*
