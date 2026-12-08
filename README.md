# AssetArray

AssetArray is an Expo and Node.js workspace for wealth advisers. It brings together client records, portfolio review, adviser tasks, meetings, decisions, and internal reports.

[![CI Pipeline](https://github.com/SakshamJ01/AssetArray/actions/workflows/ci.yml/badge.svg)](https://github.com/SakshamJ01/AssetArray/actions/workflows/ci.yml)

## Release status

The repair branch is under review in [PR #1](https://github.com/SakshamJ01/AssetArray/pull/1). The verification record identifies the tested revision, environment, and limitations. The hosted staging and production release gates are open. See the [release verification record](docs/release-verification.md) and [repair tracker](docs/assetarray-repair-progress.md).

| Area | Scope of the repair |
| --- | --- |
| Adviser workflows | The V4 API stores tasks, meetings, decisions, and internal reports in MongoDB. The release smoke exercise verifies selected audited writes across retries, restarts, and recovery. |
| Portfolio review | The desktop CSV and TSV importer previews accepted rows and commits reviewed changes to a selected server portfolio. Reviewed client links compare device and server holdings by currency. Device holdings stay local during comparison. |
| Quotes and AI | Quotes are for reference. The browser requests them through the authenticated backend. Cloud research requires an explicit provider action, and current provider entitlement still needs hosted verification. |
| Integrations | Account Aggregator, custodian feeds, live broker orders, investor report sharing, and current tax estimates are unavailable in this release contract. Broker simulations use labelled simulated fills. |
| Local storage and recovery | The desk protects supported local workspace records with account-scoped encryption. Cloud workspace backups use a separate passphrase. PDF vault content is stored on the device. |

AssetArray provides adviser decision support. Advisers and firms remain responsible for professional decisions and statutory obligations. See the [claims policy](docs/claims-policy.md).

## Local development

```sh
npm ci
npm --prefix backend ci
```

Use the [backend environment example](backend/.env.example) to configure `backend/.env` with a local or approved test MongoDB replica set, authentication, a test administrator, and the web development origin. Start the backend with `npm --prefix backend start` and the frontend with `npm run web` in separate terminals. Select the local backend URL in the web sign-in form.

## Verification

```sh
npm run typecheck
npm test
npm run build:web
```

GitHub CI builds the web and Android JavaScript bundles, scans the web build for credentials, runs Jest, and exercises the release against an isolated MongoDB replica set. Open the matching [CI run](https://github.com/SakshamJ01/AssetArray/actions/workflows/ci.yml) for its commit, test counts, release manifest, and verification evidence. The [staging runbook](docs/assetarray-staging-verification.md) covers the separate hosted checks.

## License

[MIT License](LICENSE)
