# AssetArray staging verification

Deploy the repair commit to a separate backend and frontend with an isolated, transaction-capable MongoDB deployment containing synthetic records. Report, decision, task, and meeting mutations and backup saves require a replica set or sharded cluster. Set distinct stable signing keys, set an explicit staging frontend CORS origin, and enable authentication. Keep the staging frontend API origin and its approved endpoint configuration in agreement.

## Accounts and fixtures

Use an administrator and an analyst in firm A, and an administrator in firm B. Include an empty firm, a portfolio with incomplete targets, an on-target portfolio, and a portfolio that holds 80% in a position with a 60% target. Include a holding valued at zero and a holding with an unknown value.

## Checks

1. Record the deployed commit, backend and frontend origins, and the isolated database name. Confirm `/api/health` reports `db: "connected"` and `transactionalWrites: true` before starting the workflow tests.
2. Sign in as the first administrator, refresh once, and verify the old access token is rejected. Log out and confirm that both tokens from the logged-out session are rejected. Test account switching in the same browser and confirm that the previous firm's roster, goals, messages, and vault are absent.
3. Create a manual task, a meeting with notes and follow-ups, and a decision. Restart the staging backend and confirm their records remain. Verify that an analyst cannot write tasks and a second firm cannot read the first firm's records. Retry an interrupted meeting completion and race approval against rejection of a pending decision. Verify the original task plan is preserved and exactly one decision finalization succeeds.
4. Compare data quality against the fixture counts. Verify a 20 percentage point allocation drift, no result for the on-target portfolio, and insufficient data for incomplete targets. A supplied query firm ID must not change scope. The allocation check covers recorded holdings and excludes separate cash.
5. Confirm the hosting proxy's documented source addresses before setting `TRUSTED_PROXY_CIDRS` to the exact proxy IPs or ranges. Leave it empty for direct connections. Compare requests from two distinct client networks and two instances. A single client must get one combined quota across instances, while the other retains its own quota. Confirm that limits cannot be changed with an untrusted forwarding header and that HTTP 429 includes a usable Retry-After value. Retest after a restart and the next rate window.
6. Save two staging backups with a dedicated passphrase. Restore the previous copy into a clean browser profile and reconcile roster, goals, advisor messages, vault metadata, and market message. Confirm that wrong passphrases and cross-account restores do not change local data. Interrupt a local restore and verify startup recovers pre-restore state. Separately restore a staging database backup into a fresh isolated database and rehearse deployment rollback.
7. Create and approve an internal report, restart the backend, and check its status and the client-filtered activity timeline. Create reports concurrently on two instances and verify the new audit sequence has no duplicate positions or broken hash links. Confirm investor report sharing remains unavailable.
8. In the isolated test database, temporarily reject audit inserts for report, decision, task, meeting, and backup writes. Confirm failed calls do not commit the rejected change. For a task change with multiple events, also confirm that an earlier event rolls back when a later event fails. At meeting completion, resume the saved plan after failure and check for duplicate tasks and audit events. Remove the test validator and verify clean retries.

Record actual results and any remaining defects in the repair tracker before approving production deployment.
