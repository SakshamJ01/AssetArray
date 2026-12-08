# AssetArray Repair Progress

**Plan:** `AssetArray_and_Client_Manager_Master_Blueprint.md` (Revision 1.0, supplied from the prior workspace)
**Working branch:** `codex/assetarray-repair`
**Starting revision:** `86f3d2a`
**Status:** The repair branch is on GitHub. Local verification includes a live MongoDB restart and session revocation check. Hosted staging and release gates remain open.

## R0 — Baseline

- Starting checkout was clean at `86f3d2a` on `main`.
- Baseline `npm run typecheck`: pass.
- Baseline `npm test`: 561 passed, 4 skipped, 106 passed suites, 1 skipped suite.
- Synthetic runtime probes reproduced 11 findings: AA-05, AA-06, AA-07, AA-21, AA-25, AA-28, AA-29, AA-30, AA-31, AA-36, and AA-38.
- The prior-workspace patch passed `git apply --check`; it changes only task and meeting route files. It was applied before the new repair work.
- Local verification passed 627 existing tests and two added client refresh regressions. Typecheck, backend syntax check, and the desktop web build passed. The market proxy batch also confirmed that the browser bundle excluded a synthetic public Finnhub key.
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

Local HTTP checks against the isolated database confirmed password login, analyst write denial, refresh rotation, and logout revocation. The session family now has a fixed lifetime. Retrying the same operation within 30 seconds returns the same successor tokens. Reusing a rotated token in a different request revokes the affected sign-in session. Independent sign-ins remain active. Legacy active sessions migrate at refresh. A simultaneous refresh from another tab can require signing in again because each tab creates its own request ID.

## Remaining blueprint work

The statuses below describe the code and evidence in this branch. Hosted verification is pending for every group with a deployment dependency.

| Findings | Status and remaining work |
|---|---|
| AA-01–04 | Core workspace records and saved sessions use authenticated device encryption. Workspace caches are scoped by backend, firm, and user, and open after desk unlock. The shared default PIN is gone. An authenticated account enrolls a scoped salted verifier and resets require fresh sign-in. Browser checks cover PIN enforcement, reload, migration of five protected caches, and account isolation. Unscoped or unreadable legacy records, native-device verification, and the same-origin script threat still require separate treatment. |
| AA-05–08 | Identity and route permissions hardened. Google sign-in requires an existing linked subject, verified credentials, and an active firm. Password-verified linking is available from web Settings. V4 clients, portfolios, tasks, meetings, decisions, reports, and activity enforce client assignments, with firm-wide administrator access. Task changes also require the assignee or a firm administrator. Alternate routes, investor membership, and hosted Google verification remain open. |
| AA-09–12 | Atomic refresh rotation with bounded delivery retry, session-family reuse revocation, logout after access expiry, and production endpoint pinning implemented. Verify staged authentication and endpoint configuration. |
| AA-13–17 | New backups require a separate passphrase and authenticate ciphertext and metadata. Older backups can still be decrypted with their original PIN. Local PIN enrollment and the legacy decryption migration remain open. Shared rate quotas passed across two local instances. Verify the hosted proxy, stable production signing keys, and CSP. |
| AA-18–23 | Backups retain two revisions and include the roster, market message, goals, advisor messages, and vault metadata. Restore previews changes and rolls back incomplete local writes. Verified PIN-keyed backups can be re-encrypted and migrated as the owner's first account backup. V4 meetings, decisions, reports, statement previews, and reconciliation records now persist in MongoDB. A meeting saves its follow-up plan before task creation. Integration into one canonical app data model, workflow backup export, unresolved legacy ownership review, file contents, and hosted recovery rehearsal remain open. |
| AA-24–29 | Implemented initial client and portfolio validation, version checks, KYC defaults, client links, amount handling, and timestamp preservation. Broader schema and referential validation still need staging and migration coverage. |
| AA-30–35 | Audit events use a unique per-firm sequence and a checkpoint committed with each appended event. Verification checks hashes, sequence continuity, and the recorded tail. Tenant-known security events now use the sequenced ledger. V4 reports, decisions, tasks, meetings, backups, and firm, user, client, and portfolio changes commit with audit records. Local migration preserves unreadable data, encrypts quarantine and new restore journals, and supports guided cloud-backup recovery. Historical records and native recovery still need verification. |
| AA-36–39 | Mock-backed portal and unsafe report sharing are quarantined. Direct portal URLs on the web now display the unavailable state without mounting the investor workspace or selecting cached clients. Internal reports persist with versioned approval and identify their inputs as advisor-supplied. The activity timeline reads authorized workflow events. Tax opportunities, verified report calculations, client projections, durable sharing, and investor actions remain open. |
| AA-40–44 | OpenRouter and Finnhub credentials stay server-side. Finnhub uses the authenticated backend with validated USD listings, provider timestamps, deduplicated cached reads, and a shared upstream quota. Browser bundle scans and live local HTTP tests against a synthetic upstream passed; provider entitlement and staging credentials remain unverified. AI free text, other AI routes, availability, and Ollama local mode remain open. |
| AA-45–51 | The quote viewer is read-only and synthetic market fallback requires explicit demo mode. The desktop CSV and TSV importer explicitly selects a server portfolio, resumes saved previews, and presents conflicts before committing. V4 rejects stale revisions and appends new holdings in the same transaction as the audit event. Account Aggregator and custodian feeds are unavailable in the live desk. Broker order simulations run locally and label their fills. Connecting local portfolio totals to canonical holdings and the other market, finance, integration, and delivery checks remain open. |
| AA-52–56 | Build and readiness endpoints carry the release revision and schema/feature contract. The deployed-release verifier checks the actual web entry assets and database readiness. CI scans for browser bundle secrets and verifies audited task persistence after restart on an isolated replica set. App decomposition, broad device QA, hosted health and revision checks, deployment rollback rehearsal, and historical verification claims remain open. |

**Deployment decision:** do not deploy this branch. The blueprint requires all applicable P0s closed and recovery, staging, and release evidence accepted first.

The local production-mode MongoDB check confirmed startup rejection for absent signing keys, honest unavailable metrics, login throttling, general request throttling and recovery, task persistence, firm isolation, and logout revocation.

The legacy advisor task, activity, decision, and summary endpoints now require MongoDB and explicit role permissions. Live task, activity, and decision writes survived restarting the backend. Live proxy tests confirmed that forwarding headers are ignored by default and that an explicitly trusted proxy gives distinct clients distinct quotas. The [staging checklist](assetarray-staging-verification.md) records the remaining hosted checks.

Local HTTP checks confirmed that advisor allocation opportunities use the signed-in firm's recorded holding values and target weights. Fixtures covered incomplete and on-target portfolios, zero-valued holdings, computed drift, and firm isolation. Hosted verification still requires an isolated staging service and database. The repository declares only the production service and GitHub lists no staging environment or deployment.

The desktop browser check used a built app and an isolated MongoDB replica set. It verified portfolio selection, a preview with no holdings changes, reopening the saved preview, keeping a conflicting existing holding, committing a new zero-valued holding, reading the saved result, and recording one import audit event.

The integration browser check verified the Account Aggregator unavailable screen and its handoff to statement import, the dashboard's custodian status, and completion of a labeled order simulation. The canonical portfolio and import records were unchanged. The production web bundle excluded the Account Aggregator, custodian, and broker fixture adapters.

Statement reconciliation can now use reviewed statement values for a uniquely identified holding. It shows quantity, current value, and invested value side by side. Asset class and currency must match the stored holding. Changes preserve the holding ID, acquisition date, target weight, bond terms, and tax lots. The server blocks ambiguous holdings and quantity or invested-value updates that would conflict with stored tax lots. The statement job, holding values, and audit record commit together. The release smoke includes audit rollback, concurrent retry, and a stale preview blocked after the portfolio revision moves.

New broadcast campaigns carry the firm derived from the signed-in session. Campaign reads and writes require explicit broadcast permissions. History queries the authenticated firm and excludes legacy campaigns without verified ownership. The desktop prepares only selected recipients and opens one manual draft at a time. Preparation and handoff requests are audited separately, and the API leaves sending and delivery counts unknown. A two-instance test verified concurrent retries, firm and role checks, audit rollback, and persistence across restart. A browser test used a mocked message app and verified that retrying a failed handoff record did not reopen the draft or change client contact history. Provider delivery remains unavailable.

Bond terms now validate date-only maturity, provenance, calendar time zone, exact coupon rates, and explicit coupon entries. The versioned portfolio API preserves terms when older clients omit them in holdings updates. A local replica-set test checked invalid-date rejection, preservation across backend restart, unknown legacy dates, and firm isolation. The local holding editor records the same terms in the signed-in account's workspace. Automatic alerts and synchronizing those local holdings to server portfolios remain open.

AA-47 now keeps the FY 2025–26 tax methodology in archived calculation fixtures. Current tax estimates, automatic harvesting alerts, and statutory AI responses remain unavailable pending qualified review. Advisor briefs and exports do not report tax savings from unrealized losses. The authenticated API and browser checks verified the unavailable state and continued access to portfolio gain and loss figures. The [Income Tax Department FAQ](https://www.incometax.gov.in/iec/foportal/help/all-topics/e-filing-services/objective-and-scope-new-act-faq) confirms the 1 April 2026 transition.

AA-44 now uses on-device client reviews and explicit public research actions. Captured synthetic Gemini and OpenRouter requests verified per-request confirmation, private identifier and instruction rejection, exclusion of private context and caller-supplied models, and suppression of unsupported financial figures. New research audit entries exclude the submitted query. The legacy audit endpoint now requires audit-read permission, limits results to the authenticated firm, and returns a metadata projection. Historical AI records and actual hosted provider behavior still need review.

Google sign-in now selects a linked subject after signature and claim verification. The browser Settings flow requires the active account password and registered email before creating the link and its audit event. Local tests verified signature rejection, denied email-only or wrong-subject sign-in, denied cross-firm reuse, and preserved the approved link across a backend restart. Browser verification used a synthetic Google account.

Live two-process MongoDB checks confirmed that v4 meeting notes and decisions survive restarts. A task write failed during meeting completion, then simultaneous retries produced exactly the two originally planned tasks. Concurrent approval and rejection produced one committed decision, and matching IDs in a second firm stayed isolated.

Live local checks for V4 client assignments exercised all five roles, same-firm and cross-firm exclusions, task reassignment, portfolio and workflow mutations, activity filtering, stale assignment revisions, persistence across restart, and revocation on the second server instance. Existing clients without verified assignments remain accessible to firm administrators. Firms must assign those records before bringing non-administrator staff onto the repaired routes. The investor portal remains disabled pending verified client membership.

Households require access to all recorded members for non-administrators, including clients linked from the client record. Household changes and their audit entries commit together. Import targets, job history, preview retries, commits, and reconciliation enforce client assignments. Advisor allocation and data-quality metrics use only the signed-in user's assigned portfolios, with firm-wide results for administrators. A two-instance MongoDB run verified these boundaries, successful import and idempotent reconciliation, and denial after access was revoked and the backend restarted.

Legacy advisor tasks, activity, and decisions now enforce firm and user ownership plus access to a verified client. Their writes and audit events commit together. The advisor brief reads scoped stored tasks and uses the server date. The startup migration links unscoped records only when their exact owner ID resolves to an existing user and firm. Unresolved or conflicting rows are retained for ownership review, including PIN-derived backup IDs. Previously assigned firm IDs require source records for review, and merging the separate legacy advisor model into the canonical workflow model remains open.

Roster migration preserves unreadable, malformed, and newer-format values under their original account key. It verifies that known synthetic records have reached the account's encrypted quarantine before replacing a legacy roster, and retries after an interrupted write without duplicating quarantined records. Browser storage reports failed writes and the desktop offers a retry. An authenticated user can unlock the desk, review a cloud backup, and confirm recovery of a malformed roster. Recovery verifies an encrypted copy of the unreadable original before replacing it. Changes use a verified encrypted restore journal. Older journals remain recoverable.

The web recovery key stays in IndexedDB as a non-extractable key, and mobile uses SecureStore. Ciphertext is tied to its account storage key. These copies require the original browser profile or mobile device key. Same-origin scripts can use browser-held keys. Existing active roster records remain in their current local storage format.

Older PIN-keyed backups are eligible only when the stored uploader ID, firm, and environment match the authenticated account and the record has the legacy upload provenance. The browser derives the lookup ID, decrypts locally, and re-encrypts under a separate passphrase. Confirmation creates the first account backup and its audit event in one transaction. A source digest detects changes after preview. Existing account backups and the original legacy copy stay intact. Rows without verified uploader or environment evidence require separate ownership review.

The audit verifier scans the current firm under a MongoDB snapshot and reports a modified event, missing sequence position, or mismatch with the stored checkpoint. It reports unsequenced history separately and identifies an existing chain with no checkpoint as unanchored. The first new audited append creates a checkpoint at the current tail. The checkpoint uses the same database, so privileged database changes affecting both the ledger and its checkpoint require independent evidence. Historical audit documents are retained, and audit reads omit private snapshots.

The browser Document Vault stores actual PDF bytes and metadata together under the signed-in account and client, encrypted with the device key. File storage is browser-local and limited to 1 MB per PDF. Identity records use the approved external document system. Imported PDFs can be downloaded or removed through the vault. Earlier unscoped records stay in storage pending ownership review. The Tools screen displays historical and newly added metadata as document references. The vault opens the existing server-backed statement importer in place of its local holdings merge. Cloud backup still includes references only.

The native vault now uses the system PDF picker and export sheet. The same account-scoped encryption protects PDF bytes and metadata. Android and iOS save encrypted generations in app-private file storage and use a short pointer in the key-value store. A failed pointer write retains the previous readable generation. Native import clears the picker copy after reading, and export clears its temporary plaintext after the device sheet returns. A file sent to a chosen destination is outside the local vault. The cloud backup still carries references only, and real-device validation remains open.

The active account roster, holdings, goals, advisor messages, market message, document references, and saved session use device encryption. The app opens the account workspace after desk unlock and verifies writes when migrating valid legacy records. Restore rolls back those fields to encrypted values. Passive disk inspection of the covered fields yields ciphertext. Same-origin browser code can still use the IndexedDB key. Unreadable and unscoped historical records remain available for review and may still be plaintext.

### Canonical client identity dry run (AA-23)

The Clients screen compares the unlocked device roster with identities the signed-in user can read in their firm. It reports exact-ID matches, field differences, duplicate or invalid IDs, and identities visible on only one side. Same-name entries with different IDs stay separate. An ID match is a review result and confers no permissions. The request reads only the server's client ID, name, email, and phone, and sends no device client records or holdings.

The local Chromium and MongoDB verification exercised the comparison on the production web build. It checked a conflicting client identity, advisor assignment scope, another firm's record, omitted private fields, and unchanged server records after the review.

An authorized user can record and remove a reviewed link between a device client ID and a server client ID. MongoDB scopes the mapping to the firm and the signed-in account and enforces a single counterpart for each ID within that account. The server verifies client access and the reviewed identity version before creating the mapping and records each mutation in the audit chain. The review hides the server ID if the user loses access to that client. Retrying an existing pair returns its recorded link.

The production web build verified that an explicit link sends IDs and the reviewed version, survives a backend restart, stays outside another advisor's view, and can be removed with a second audit event. Link creation and removal leave the identity and portfolio records intact.

A device-only client can be previewed and imported individually as a server lead with pending KYC. The preview shows the name, email, and phone that will be uploaded. The backend creates the identity, account-scoped link, and both audit events in one transaction. A versioned checksum records the reviewed source values. A matching retry returns the saved result. Changed contact information, a pre-existing exact server ID, or a previously imported source with a removed link require review. The user can compare differences on approved links even when the device and server IDs differ.

The browser test covered cancel, confirmation, the minimized request, and access from another advisor. The release smoke exercises concurrent requests, retry conflicts, audit history, and restart persistence. Real-data approvals, bulk reconciliation, authority for holdings, and application cutover are open.

### Portfolio date projection

After a reviewed client link, the desk can preview and explicitly share a verified bond maturity or an individually confirmed coupon date. Each event stores only the kind, calendar date, time zone, date of source verification, and opaque references. The linked device roster contributes one opaque portfolio reference per link. Holdings, instrument labels, balances, and supporting documents stay on the device. The server scopes every read and mutation to the linking account and rechecks access to the server client.

Revising a previously shared date preserves its event ID and requires the current revision. Replaying an identical request produces no new revision. Withdrawing a date marks it cancelled; removing the client link cancels its shared dates in the same transaction.

An adviser with task-write access can choose follow-up offsets for a shared date and complete pending reminders from the sharing panel. Each selected offset creates one durable task assigned to the publishing account. The due date is a calendar day in the event time zone. Date corrections update open tasks in place. Withdrawal, link removal, or removing an offset cancels only pending generated tasks. Completed tasks retain their original due dates and completion history. A reminder canceled manually stays canceled on date corrections. The existing V4 task API reads these records, and task mutations and projection updates share the same MongoDB transaction and audit boundary.

The adviser dashboard loads the signed-in task owner's reminders into the main queue. Today and Upcoming use each reminder's calendar time zone. Today includes overdue reminders, and Completed preserves task history. The queue can complete authorized tasks through the V4 task API and shows an error when it cannot load saved reminders. The client shortcut follows a reviewed ID link that exists in the unlocked device roster. The endpoint exposes the client display name and task details without sending the linked portfolio event or instrument references.

Reminders are in-app tasks. External delivery, the standalone CRM consumer, additional event types, and hosted verification remain open.

The Android JavaScript bundle now exports successfully after replacing a Node-only ingestion hash import with the app's portable SHA-256 implementation. The compatibility test checks historical UTF-8 fingerprints. CI also runs the Android bundle export. SecureStore and phone interactions still need device testing.
