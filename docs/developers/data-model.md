# Data model

Source of truth: [`prisma/schema.prisma`](../../prisma/schema.prisma). Migrations are in [`prisma/migrations/`](../../prisma/migrations/). This page explains the model; the schema file has the exact fields.

ClothSeeker is a **single brand**. There are no sellers, stores, store members or payouts.

## Conventions

- **IDs** are UUIDs. `User.id` equals the Supabase `auth.users.id`; there is no cross-schema foreign key.
- **Table and column names** are `snake_case` in Postgres (`@@map` / `@map`) and `camelCase` in TypeScript.
- **Money** is an `Int` in minor units (poisha; 1 BDT = 100 poisha). Columns end in `Minor` (`priceMinor`, `totalMinor`). The currency is BDT ([`lib/money.ts`](../../lib/money.ts)).
- **Timestamps:** `createdAt` everywhere; `updatedAt` on mutable tables.
- **Row Level Security** is enabled on every table with **no policies**. See [Security](#security-row-level-security).

## Entities

| Area | Model | Purpose | Key constraints and indexes |
|---|---|---|---|
| Users | `User` | Profile and role (`CUSTOMER` or `ADMIN`) | `email` unique |
| Catalog | `Category` | Casual, Party, … | `slug` unique |
| | `Product` | A garment for sale. `garmentType` (`dress`, `shirt`, `panjabi`) decides its shop section (Women/Men), size chart, wording and template style groups; it's fixed once a template exists. `status` is `DRAFT`, `ACTIVE`, `ARCHIVED` or `PRIVATE`; only `ACTIVE` products are visible in the shop. A `PRIVATE` product is a customer's own dress made from their photo (`ownerId`, set null if the account goes; see [ai-pipelines.md](ai-pipelines.md#your-own-dress-mode-own-libown-dressbuildts)): only its owner can design on it, the team's catalogue screens never show it, and it's ordered only through a quote. Optional `lengthCm` (shoulder to hem, size M, 30–200) places the hem in try-on fit | `slug` unique; indexes (`status`, `categoryId`), (`status`, `garmentType`), (`ownerId`) |
| | `Variant` | One size and color of a product, with its price and stock | `sku` unique; unique (`productId`, `size`, `colorName`); index (`productId`, `isActive`) |
| | `CustomizationTemplate` | Customization rules for one product. `config` is versioned JSON, read only through `parseTemplateConfig()` ([`types/template.ts`](../../types/template.ts)). `version` increments on every save (optimistic locking) | `productId` unique (1:1) |
| Design | `Design` | A customer's design. `spec` is a versioned DesignSpec (Phase 3). `referenceIsDrawing`: the reference picture is the customer's drawing, not a photo (wording only) | index (`customerId`, `updatedAt`) |
| | `AIRound` | One AI design round: instruction, attachments, 2 options, up to 4 in rounds made before 2026-12-01 (`options` JSON: title, summary, DesignSpec, motif key; `optionKeys`: previews), chosen index, `generation`, the producing `jobId` (unique) | index (`customerId`, `createdAt`) for the daily quota; (`customerId`, `inputHash`) for the cache |
| | `AIJob` (`ai_jobs`) | The worker queue: payload, attempts/`maxAttempts`, lease (`lockedAt`/`lockedBy`), `result` (`{ roundId }`), customer-safe `errorCode`. See [ai-pipelines.md](ai-pipelines.md) | index (`status`, `runAfter`) for claiming; `inputHash` for in-flight dedupe |
| | `TryOnPhoto` | Consented try-on upload (`consentAt`, `checkedAt` once the photo check passed). Unsaved photos are deleted after 24 h; rows stay with `deletedAt` for the audit trail. See [try-on.md](try-on.md) | index (`saved`, `createdAt`) for cleanup |
| | `TryOnResult` | One try-on: photo, design or product, `garmentHash` (for "your design changed"), `fit` (height, size and the girths measured from the photo, or null; cleared when the result is deleted), private `resultKey`, `saved`, producing `jobId` (unique). Unsaved results are deleted after 24 h | (`saved`, `createdAt`) for cleanup; (`customerId`, `createdAt`) for the daily limit; (`customerId`, `inputHash`) for the cache |
| | `BodyProfile` | A customer's remembered `heightCm` (120–220) for try-on fit, kept only when they tick "Remember on my account"; deleted with the account. Personal data: never logged. See [try-on.md](try-on.md#fit-height-and-the-photo) | `userId` unique |
| | `DecorationCutout` | A decoration a customer cut out of a ClothSeeker product photo: source `productId` (set null if the product is deleted) and `productName`, `imageIndex`, `settings` (box, strength, colour swaps), private `imageKey` in `design-assets/{customer}/cutouts/`, size and `palette`. Used in designs as an image layer. See [design-spec.md](design-spec.md#decorations-taken-from-other-dresses) | `imageKey` unique; (`customerId`, `createdAt`) for the daily limit and "Your cut-outs" |
| | `QuoteRequest` | Special-tailoring quote for a photo-started design: customer `notes`, frozen `specSnapshot` + own `previewKey`, `referencePhotoKey` (and `referenceIsDrawing`, copied from the design), team reply (`priceMinor`, `responseNote`) within 24 h (`respondBy`), price valid until `expiresAt` (7 days) | (`status`, `respondBy`) and (`status`, `expiresAt`) for the queue and expiry |
| Commerce | `Cart`, `CartItem` | One cart per customer. A line is `READY_MADE`, `CUSTOM_DESIGN` or `QUOTE` | `Cart.customerId` unique; unique (`cartId`, `variantId`) |
| | `Order` | One checkout: payment `status` (`PENDING_PAYMENT`, `PAID`, `CANCELLED`, `REFUNDED`), shipping snapshot, subtotal + delivery fee, `expiresAt` for unpaid orders | `number` unique; **`idempotencyKey` unique**; `paymentRef` unique |
| | `OrderItem` | One order line with **snapshots** (name, size, color, unit price, design spec, preview + print files) and its fulfilment `status` | index (`status`, `createdAt`) |
| | `Payment` | One gateway payment for an order (`providerRef`, status, amount) | `providerRef` unique |
| | `PaymentEvent` | Webhook events already processed | **`eventId` unique** (idempotency) |
| | `Refund` | Money returned for an item or the delivery fee | **`uniqueKey` unique** (`item:<id>`, `delivery:<paymentId>`) |
| | `QcPhoto` | Front/back quality-check photos (private bucket) | index (`orderItemId`, `createdAt`) |
| | `CourierEvent` | Courier status updates already processed (and tracking history) | **`eventId` unique** |
| | `OrderEvent` | Order timeline: every status change with its actor (SYSTEM, CUSTOMER, ADMIN, COURIER) | index (`orderId`, `createdAt`) |
| | `Shipment`, `Review`, `Dispute` | Minimal now, extended in Phases 4, 5 and 8 | one shipment and one review per order item |
| Oversight | `FlaggedItem` | Brand-logo detections for admin review | index (`status`, `createdAt`) |
| | `AuditLog` | Append-only record of sensitive actions; no secrets or personal data in `metadata` | index (`createdAt`), (`targetType`, `targetId`) |

## Order item lifecycle

```
Ready-made:  PENDING_PAYMENT → PAID → READY_TO_SHIP → SHIPPED → DELIVERED
Custom:      PENDING_PAYMENT → PAID → AWAITING_ACCEPTANCE → ACCEPTED → IN_PRODUCTION
             → QC_SUBMITTED → READY_TO_SHIP → SHIPPED → DELIVERED
Any time:    CANCELLED, REFUNDED, DISPUTED (rules in Phase 4)
```

Disputes: `Dispute` (reason, customer `photoKeys`, outcome `RESOLVED_REFUND`/`RESOLVED_REJECTED`, `resolution`, `resolvedAt`). Oversight: `FlaggedItem` gains `reviewNote`/`reviewedAt`; `AiLimitHit` (customer refused by a daily limit, for /admin/ai; features `DESIGN_ROUND`, `TRY_ON`, `SUBMISSIONS`, `CUTOUT`); `WorkerHeartbeat` (worker id, providers, `lastSeenAt`); `AuditLog.actorRole` (ADMIN/CUSTOMER/SYSTEM, kept when an account is deleted).

Emails: `Notification` outbox (kind, `uniqueKey` unique, payload of ids only, status QUEUED/SENDING/SENT/FAILED, attempts, `runAfter`). See [notifications.md](notifications.md).

Quote states (`REQUESTED`, `QUOTED`, `DECLINED`, `ACCEPTED`, `EXPIRED`, `WITHDRAWN`) live on `QuoteRequest`, because an `OrderItem` only exists after checkout. All moves go through one module; see [order-lifecycle.md](order-lifecycle.md).

## Template config versions

| `schemaVersion` | Shape |
|---|---|
| 1 (Phase 1 seed) | regions, placement areas in cm, style options, colors |
| 2 | adds `garmentImages` (front/back keys); a `rect` (0–1 fractions) on each placement area; `referenceImageKey` on style options; `allowedPatterns` / `allowedFonts` (ids from `lib/catalog/patterns.ts` / `fonts.ts`); `addOns` prices |
| 3 | adds `masks` (front/back keys) on each region and `allowedDecorations`; a recolorable region needs a mask to go live |
| 4 | adds `styleVariants`: garment pictures for particular style choices (`side`, `match` on neckline / sleeve length / dress length, `image`, `masks` by region id). The most specific match wins; without one, the closest style picture (length counts most, then sleeves), then `garmentImages` and the region masks ([`lib/design/garment-variant.ts`](../../lib/design/garment-variant.ts)) |
| 5 | adds `recolor` (`multiply` for light drawings, `shade` for photos of any colour) and an optional `defaultStyle` that new designs start with |
| 6 | placement areas may set `clipToFabric` (trim items to the garment outline; optional, no version bump). Adds `garmentType` (`dress`, `shirt`, `panjabi`; [`lib/catalog/garment-types.ts`](../../lib/catalog/garment-types.ts)). `styleOptions`, a style picture's `match` and `defaultStyle` are keyed by that type's style groups (a dress: neckline / sleeveLength / dressLength; a shirt: collar / sleeveLength / fit; a panjabi: collar / sleeveLength / length), and `styleOptions` must have exactly those groups |
| 7 | adds `finishes: { embroidery, sequins }`: the price per item of each finish besides print, or `null` when the garment doesn't offer it ([`lib/catalog/finishes.ts`](../../lib/catalog/finishes.ts)). Upgraded templates offer both at ৳250 and ৳350 |
| 8 (current) | adds `materials: { default, options: [{ id, addOnPriceMinor }] }`: the fabrics the garment can be made in ([`lib/catalog/materials.ts`](../../lib/catalog/materials.ts): cotton, linen, khadi, muslin, silk, satin, georgette, chiffon, wool blend). `default` is the garment's own fabric (what its photo and ready-made price show); it must be offered, at 0 extra. Upgraded templates are cotton and offer the usual fabrics for their garment type at the default prices (`defaultMaterials`) |

`parseTemplateConfig()` upgrades v1 → … → v8 when a row is read, so no data migration is needed. Saving always writes the current version. Image keys in a template must start with the product's own id.

## Audit log

Every admin mutation writes an `AuditLog` row in the same transaction as the change ([`lib/admin/audit.ts`](../../lib/admin/audit.ts)). Actions so far:
- `product.create`, `product.update`, `product.status`
- `variant.create`, `variant.update`
- `product.photo.add`, `product.photo.remove`, `product.photo.cover`
- `template.create`, `template.update`, `template.state`

Metadata holds ids, field names, statuses and versions only.

## Why snapshots

An `OrderItem` copies the product name, size, color and unit price at payment time. A later catalog edit (price change, rename, archive) never changes a past order or its total.

## Security: Row Level Security

Supabase serves the `public` schema through its REST and GraphQL API to anyone with the publishable key. ClothSeeker never uses that API for data; all access goes through server-side Prisma, which connects as the table owner. The migration `…_enable_rls` turns RLS on for every table **with no policies**, so the `anon` and `authenticated` API roles can read and write nothing.

**Every migration that creates a table must also run `ALTER TABLE … ENABLE ROW LEVEL SECURITY`.** Three checks catch a missed table:
- `pnpm db:check` (local database)
- `tests/integration/rls.test.ts` (test database, CI)
- the manual probe in [testing.md](testing.md#rls-probe)

## Seed data

`pnpm db:seed` ([`prisma/seed.ts`](../../prisma/seed.ts), data in [`prisma/seed-data.ts`](../../prisma/seed-data.ts)) is idempotent. It creates:
- 1 admin and 3 customers (Supabase Auth users plus `User` rows)
- 5 categories
- 15 active dresses and 1 draft
- 145 variants, about 10% sold out
- 5 active customization templates

Prices are ৳1,800–৳9,500, with an XL/XXL surcharge.
