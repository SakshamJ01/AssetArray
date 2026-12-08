# AssetArray Repair Progress

**Plan:** `AssetArray_and_Client_Manager_Master_Blueprint.md` (Revision 1.0, supplied from the prior workspace)
**Working branch:** `codex/assetarray-repair`
**Starting revision:** `86f3d2a`
**Status:** R0 baseline captured; R1 and an initial R2 slice implemented locally. Deployment gate remains closed.

## R0 — Baseline

- Starting checkout was clean at `86f3d2a` on `main`.
- Baseline `npm run typecheck`: pass.
- Baseline `npm test`: 561 passed, 4 skipped, 106 passed suites, 1 skipped suite.
- Synthetic runtime probes reproduced 11 findings: AA-05, AA-06, AA-07, AA-21, AA-25, AA-28, AA-29, AA-30, AA-31, AA-36, and AA-38.
- The prior-workspace patch passed `git apply --check`; it changes only task and meeting route files. It was applied before the new repair work.
- Final local suite after the current changes: `npm test` — 582 passed, 4 skipped, 112 passed suites, 1 skipped suite. `npm run typecheck` and `npm run check --prefix backend` pass.
- Ten of the original synthetic findings stopped reproducing. The original AA-21 probe constructs the router with its in-memory test adapter, so it does not exercise the MongoDB repository used by the server.
- `npm run build:web`: pass after endpoint pinning changes. Bundle scan found zero occurrences of `EXPO_PUBLIC_OPENROUTER_API_KEY`, the direct OpenRouter API URL, or an OpenRouter authorization header.
- Reviewed the attached `AssetArray-openrouter-server-only.patch`. Its provider diff overlaps the current provider changes and fails `git apply --check`; its server-only behavior is already implemented, and the successful-stream regression it supplied is covered in `openrouterSecurity.test.ts`.
- No production database, real client records, credentials, live login, staging environment, deployed revision, or recovery backup were accessed or verified. These are still required for R0 release readiness.

## R1 — Security and authorization slice

| Finding | Change | Verification |
|---|---|---|
| AA-05 | Unknown/missing roles normalize to no role; permission checks grant nothing. Auth middleware and server auth reject tokens without a firm, subject, or recognized role. User provisioning rejects unknown roles. | RBAC and tenant tests; runtime probe no longer reproduces unknown-role write access. |
| AA-06 | Added route-level permissions to tasks, decisions, meetings, activity, ingestion, reconciliation, rebalancing, AI, and reports. | Route authorization tests plus task/workflow suites. |
| AA-08 | Removed Google sign-in auto-provisioning; unregistered accounts are audited and rejected until invited to an authorized firm. | Auth source-contract regression and backend auth suite. |
| AA-07, AA-36 | Quarantined mock-backed investor portal API. It returns 503 and cannot select another client or serve sample balances. | Portal route regression tests and runtime probes. |
| AA-38 | Quarantined report share creation/redemption until durable, hashed tokens and client-safe projections exist. | Route regression tests; draft share no longer returns an accessible report. |
| AA-40 | Removed client-side OpenRouter key lookup and direct-provider fallback. OpenRouter calls use the authenticated backend proxy. | Provider security test with a synthetic public-key variable; AI provider suites. |
| AA-42 | OpenRouter stream EOF without an explicit completion marker is reported as failure. | Provider regression test for partial stream termination. |
| AA-12 | Production authenticated backend requests accept only the approved HTTPS origin; unapproved saved endpoints clear the session. Development custom endpoints remain usable. | Endpoint normalization/security tests, typecheck, and rebuilt production web bundle. |

## R2 — Data integrity and architecture slice

| Finding | Change | Verification |
|---|---|---|
| AA-24 | Client PATCH accepts an allowlist of bounded fields and requires `expectedVersion`; unrecognized/prototype-style fields are rejected. | Mock database route test for injection-shaped field and stale version. |
| AA-25 | Missing or invalid KYC status defaults to `PENDING`; missing/invalid lifecycle state defaults to `Lead`. | Model regression tests and runtime probe. |
| AA-26 | Portfolio creation requires a linked client in the authenticated firm. | Mock database route test. |
| AA-27 | Holdings updates require an explicit array and `expectedVersion`; compare-and-set conflict returns 409. | Mock database route tests for missing array and stale version. |
| AA-28 | Valid zero quantities/values remain zero; unknown amounts remain null; cash contributes to total wealth while P&L remains position-only; acquisition date aliases normalize. | Model regression tests and runtime probe. |
| AA-29 | Public serialization preserves stored timestamps. | Model regression tests and runtime probe. |
| AA-32 | Required indexes now fail database readiness instead of being silently ignored; sync owner uniqueness is tenant-scoped. | Index failure and unique-index contract tests. |
| AA-33 | Removed the unused second `MongoClient` from `backend/server.js`; `DatabaseManager` owns the server database lifecycle. | Backend syntax check and index/readiness tests. |
| AA-21 (tasks) | The server now stores v4 tasks and meeting follow-up tasks in MongoDB, scoped by firm. Task updates reject conflicting writes. Meeting completion can retry task creation after a storage failure. | Against isolated local MongoDB, both task types survived a backend restart. Two synthetic firms kept separate records with the same task ID. Mock collection, route retry, and index tests also passed. Hosted staging verification remains pending. |

Local HTTP checks against the isolated database confirmed password login, analyst write denial, refresh rotation, and logout revocation. After the session binding fix, the old access token returned HTTP 401 after refresh or logout, and only one of two concurrent refresh requests succeeded. Access tokens issued before the fix require a refresh or a new login. Hosted staging and refresh-family reuse or delivery retry policy remain open.

## Open release blockers

- AA-03 partial repair. The app scopes its core roster, goal, message, vault, and market caches by verified backend, firm, and user. It clears those views at logout and does not automatically assign legacy shared data to an account. A reviewed recovery path for legacy data, the remaining module caches, and the hosted browser account-switch check are pending.

- AA-01–04, AA-09–11, AA-13–17: local PII/session protection, enrollment, account partitioning, refresh/logout behavior, PIN envelope redesign, abuse controls, stable production secrets, CSP, and AI context minimization remain open.
- AA-18–23, AA-30–35: backup ownership/revisions/recovery, durability for remaining workflows, canonical model migration, additional client/portfolio edit integrity, audit outbox/chain guarantees, and local migration failure handling remain open. Meeting records still use process memory. Existing in-memory task records need export from any running instance before cutover if they must be retained.
- AA-37–56: static adviser metrics, finance/provider truth, remaining mock integrations, fixed-income terms, and UX/operations items remain open.
- Staging data recovery, deployed SHA, full staging tenant/role tests, bundle audit, production configuration verification, end-to-end critical flows, rollback rehearsal, and owner acceptance are not complete.

**Deployment decision:** do not deploy this branch. The blueprint requires all applicable P0s closed and recovery, staging, and release evidence accepted first.
