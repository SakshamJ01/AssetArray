# AssetArray v3.1 REST API Specification

> Historical v3.1 API reference. For the repair's current readiness, authentication, and workflow checks, see the [staging runbook](assetarray-staging-verification.md).

## Base URL
- Production: `https://assetarray.onrender.com`
- Local Development: `http://localhost:5000`

All request payloads and responses use `Content-Type: application/json`.

---

## 1. System & Health

### `GET /api/health`
Returns service availability, active engine version, and database connectivity.

**Response `200 OK`**:
```json
{
  "status": "healthy",
  "version": "3.1.0",
  "timestamp": "2026-09-05T04:30:00.000Z",
  "mongoConnected": true,
  "engines": {
    "attribution": "brinson-fachler-v1.1",
    "tax": "in-tax-ay2026-27",
    "healthScore": "health-score-v1.2",
    "monteCarlo": "mulberry32-seeded"
  }
}
```

---

## 2. Authentication & Session

### `POST /api/auth/login`
Authenticates advisor credentials and issues JWT token pair.

**Request Body**:
```json
{
  "username": "advisor@assetarray.app",
  "password": "AdvisorPassword123!"
}
```

**Response `200 OK`**:
```json
{
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6...",
  "user": {
    "id": "adv_01",
    "username": "advisor@assetarray.app",
    "role": "ADVISOR"
  }
}
```

---

### Google identity enrollment

`POST /api/auth/google` accepts `{ "idToken": "…" }`. The server verifies the token signature, issuer, audience, expiry, and verified email. A successful sign-in requires a Google subject already linked to an active member of an active firm.

From web Settings, a signed-in advisor can enroll Google with `POST /api/auth/google/link` using the current session bearer token and `{ "idToken": "…", "password": "…" }`. The Google email must match the registered advisor email. The link and its audit event commit together. A Google subject can belong to only one account, and linking cannot replace an existing subject. Old unlinked accounts continue to use their normal password flow.

## 3. Zero-Knowledge Synchronization

### `POST /api/sync/push`
Uploads client-side symmetrically encrypted vault state. The server stores ciphertext without access to decryption keys.

**Headers**: `Authorization: Bearer <token>`

**Request Body**:
```json
{
  "ownerId": "adv_01_hash_abc",
  "payload": "encrypted_base64_string_salt_iv_ciphertext",
  "clientTimestamp": "2026-09-05T04:30:00.000Z"
}
```

**Response `200 OK`**:
```json
{
  "success": true,
  "updatedAt": "2026-09-05T04:30:01.120Z",
  "revision": 42
}
```

### `GET /api/sync/pull`
Retrieves the latest encrypted vault state for the authenticated advisor.

**Headers**: `Authorization: Bearer <token>`

**Response `200 OK`**:
```json
{
  "payload": "encrypted_base64_string_salt_iv_ciphertext",
  "updatedAt": "2026-09-05T04:30:01.120Z",
  "revision": 42
}
```

---

## 4. Server-Side Validated Analytics (Optional Compute)

### `POST /api/analytics/attribution`
Calculates Brinson-Fachler performance attribution against a standardized benchmark.

**Request Body**:
```json
{
  "holdings": [
    {
      "assetName": "HDFC Bank Ltd",
      "assetClass": "Stocks",
      "currentValue": 500000,
      "investedValue": 400000
    },
    {
      "assetName": "Govt of India 7.18% 2033",
      "assetClass": "Bonds",
      "currentValue": 300000,
      "investedValue": 290000
    }
  ],
  "benchmarkSymbol": "BALANCED_65_35"
}
```

**Response `200 OK`**:
```json
{
  "portfolioReturn": 0.174,
  "benchmarkReturn": 0.099,
  "totalActiveReturn": 0.075,
  "summary": {
    "allocationEffect": 0.008,
    "selectionEffect": 0.059,
    "interactionEffect": 0.008
  },
  "isReconciled": true,
  "methodologyVersion": "brinson-fachler-v1.1"
}
```

---

## 5. Tax analysis availability

Authenticated `POST /api/portfolios/tax-harvest` returns HTTP 503 and code `TAX_RULESET_REVIEW_REQUIRED`. The response includes the archived methodology version and FY 2025–26 dates for reference. It contains no calculation. Explicit or recognized tax-analysis requests to `POST /api/ai/stream` return the same status. Advisor brief tax opportunity counts are null and omitted from grounded claims.

## Public AI research

Authenticated public requests to `POST /api/ai/research` and cloud requests to `POST /api/ai/stream` require `publicResearchConfirmed: true`. Submit a public market question of 2–600 characters. The boundary rejects recognized private identifiers and attempts to override instructions. Cloud prompts contain the normalized public query and server instructions. Portfolio context, client context, and caller-supplied model IDs are excluded. Streaming calls stay with the selected provider. The backend rejects detected financial figures when the provider response lacks verified sources.

The desktop's client review and default Copilot run on device. The Gemini and OpenRouter public actions explicitly name their provider. The public research history saves the generated result and audit metadata. Raw prompts are excluded from new research records and audit entries.

## V4 statement import and reconciliation

These endpoints require a bearer token and scoped portfolio permissions. Writes require a transaction-capable MongoDB deployment. The portfolio and its existing holdings must have the same explicit currency.

Use `GET /api/v4/ingestion/targets` to list up to 200 portfolios in the signed-in firm, with the current version and currency. Pass `clientId` to scope the list to a client. Use `GET /api/v4/ingestion?portfolioId=<id>` to list the most recent 20 import jobs for that portfolio and resume a saved preview.

1. Send `POST /api/v4/ingestion` with a unique `Idempotency-Key` header and the current portfolio version. Use mapped holding rows as `rawInput`. File and text parsers must map their output before sending it. An accepted request saves a preview and leaves the portfolio unchanged. Repeating the same key and input returns the existing preview. Reusing the key for different input returns HTTP 409.
2. Read the preview at `GET /api/v4/ingestion/:id`. A preview with invalid rows is `FAILED` and cannot be committed. For a valid preview, fetch conflicts with `GET /api/v4/reconciliation?jobId=<id>`.
3. Resolve each conflict with `POST /api/v4/reconciliation/:id/resolve`, using `{"resolution":"KEEP_EXISTING","note":"Verified against the current holding"}`. This records the choice to skip the conflicting row. It does not change portfolio holdings.
4. Confirm the import with `POST /api/v4/ingestion/:id/commit`. A commit appends new positions and records its audit event in the same transaction. If the portfolio version changed after preview, the commit returns HTTP 409. Retrying a completed commit returns the saved result.

Example preview body:

```json
{
  "sourceType": "BROKER_CSV",
  "portfolioId": "example-portfolio",
  "expectedVersion": 2,
  "rawInput": [
    {
      "ticker": "ACME",
      "assetName": "Example Equity",
      "quantity": "10",
      "currentValue": "1,23,456.70",
      "investedValue": "100,000.00",
      "currency": "INR",
      "assetClass": "Stocks",
      "acquisitionDate": "2024-02-29"
    }
  ]
}
```

Acquisition date is optional in `YYYY-MM-DD` form. Rows with unmapped fields, duplicate tickers, invalid number grouping, negative values, or currencies that differ from the portfolio are rejected. The desktop importer maps up to 500 rows from a CSV or TSV before sending them to the server. Users select a server portfolio, review the saved preview, resolve any conflicts by keeping existing positions, and commit the remaining new positions.

## Broadcast campaign records

`POST /api/broadcast` requires `broadcast:write`. The desktop sends a `requestId`, a campaign `channel`, and `recipients` with `clientId`, `channel`, and `ready`. The server assigns the authenticated firm's ID and records prepared or skipped recipients. Reusing a request ID with the same recipients returns the saved campaign. Reusing it with different input returns HTTP 409. The desktop keeps contact addresses and draft text on the device.

After the application requests that a messaging app open a draft, it records the request with `POST /api/broadcast/:campaignId/recipients/:deliveryId/handoff`. Only the campaign creator in the authenticated firm can record the request. A retry returns the same state. Preparation and handoff records commit with audit events and require a transaction-capable database.

`GET /api/broadcast/history` requires `broadcast:read` and returns recent campaigns from the authenticated firm, with a default limit of 10 and a maximum of 25. The response counts recipients prepared and recipients with a handoff request. Administrators, advisors, and operations staff have broadcast permissions. Older records without a verified firm assignment stay out of history. Legacy `queued` records map to prepared counts. The `sentCount` and `deliveredCount` fields are `null` because the app has no provider confirmation.

## Bond terms

`POST /api/v4/portfolios` and `PUT /api/v4/portfolios/:id/holdings` accept a `fixedIncomeTerms` object on holdings with `assetClass: "Bonds"`. A version-checked holdings update that omits the object preserves the stored terms for the same holding ID. Explicit `null` clears them. A legacy bond without terms returns `status: "UNKNOWN"`, null maturity and coupon rate, and an empty schedule.

Recorded terms require a source reference. An advisor can mark the source `VERIFIED` by recording the verification date. Instrument dates and explicit payment or record dates use calendar `YYYY-MM-DD` in the specified time zone. The coupon rate uses an exact percentage string such as `"7.125"`. A coupon entry keeps its ID across edits and has an `EXPECTED`, `CONFIRMED`, or `CANCELLED` schedule state. Confirmation requires verified terms and describes the scheduled date. The schedule and maturity remain independent of actual payment or redemption.
