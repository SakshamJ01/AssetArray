# AssetArray release verification

The repair branch is under review. Hosted staging has yet to verify the repair revision. The release requires the hosted checks in the [staging runbook](assetarray-staging-verification.md).

## Evidence recorded for each CI revision

Open the run for the revision under review. The `assetarray-verification-evidence` artifact identifies the tested checkout, workflow run and attempt, environment, completed checks, test counts, and web entry hashes. The `assetarray-release-manifest` artifact identifies the web build and release contract. For pull requests, GitHub Actions tests a merge revision. The branch push run identifies the branch commit directly. Both run types use synthetic records. [CI run history](https://github.com/SakshamJ01/AssetArray/actions/workflows/ci.yml)

## Recorded baseline for the repair review

| Area | Revision and environment | Evidence and limits |
| --- | --- | --- |
| Build and regression | `f8ae45e87e566efd254a4157e981d28ed6d028f4`, isolated GitHub Actions push run | Typecheck, web credential scan, Android JavaScript export, and 671 passing tests across 137 suites. The Android export checks bundling. Physical-device workflows remain pending. [Branch CI](https://github.com/SakshamJ01/AssetArray/actions/runs/48129085881) |
| Durable workflows and recovery | Same branch revision and an isolated MongoDB replica set | The smoke run verifies authenticated readiness, two-instance sessions and rate quotas through a local proxy fixture, selected audited mutations across restart, and archive restore into a separate database. It compares the task, portfolio, audit records, and index, and checks that recovery requires fresh sign-in. Provider and hosting configurations remain unverified. [Release smoke logs](https://github.com/SakshamJ01/AssetArray/actions/runs/48129085881/job/147700037811) |
| Portfolio comparison | `6563979c9e571c7ae9edce3b8b2a8acda4aa159e`, local Chrome desktop and mobile viewport with isolated MongoDB | Reviewed links restrict access to assigned clients. A bodyless request retrieves server totals and shows cash separately. The browser picked up a changed total on refresh, and the release smoke verified that a committed statement updates the compared totals. These checks used synthetic holdings. Existing device holdings need approved reconciliation and a migration decision before cutover. [Repair tracker](assetarray-repair-progress.md) |
| External accounts and services | Hosted staging pending | Verify Google sign-in with the registered staging origin and check the provider entitlements, the hosting proxy, restart behavior, and recovery through the actual host. [Staging runbook](assetarray-staging-verification.md) |
| Features outside the release contract | Disabled or simulated in the repair branch | Investor portal access, Account Aggregator, custodian feeds, live broker routing, and current tax estimates are disabled by the release contract. Order simulation stays labelled as such. [Release contract](../backend/releaseContract.json) |

## Hosted release evidence

For each feature tested on a hosted release, record the full commit, frontend and backend origins, date, test role and data class, observed result, and evidence link. Record the outcome for skipped checks. Confirm the advertised release and backend readiness against the intended build before assigning a hosted status. Use the current evidence when updating active feature descriptions or making deployment decisions. [Staging runbook](assetarray-staging-verification.md)

## Historical records

The [September 2026 verification report](full-system-verification/FINAL_VERIFICATION_REPORT.md), [V4 release gate](v4/implementation/V4_RELEASE_GATE.md), [beta gate](v4/operations/POST_REMEDIATION_GATE.md), and [AI provider check](v4/operations/AI_LIVE_VERIFICATION.md) describe their original releases and test windows. Their results remain available for comparison with current runs.
