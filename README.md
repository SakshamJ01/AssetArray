# AssetArray

![AssetArray Private Wealth banner with illustrated portfolio charts and a gold-and-green diamond logo](docs/assetarray-hero.jpg)

AssetArray is a private wealth workspace for advisers who need to review client portfolios, see what needs attention, and document decisions. The hosted app adapts to desktop and phone, with Gold, Ivory, and Terminal themes.

[Open AssetArray](https://asset-array.web.app/) · [Architecture](docs/architecture.md) · [Release verification](docs/release-verification.md)

[![CI Pipeline](https://github.com/SakshamJ01/AssetArray/actions/workflows/ci.yml/badge.svg)](https://github.com/SakshamJ01/AssetArray/actions/workflows/ci.yml)

*The banner is an illustration. The performance and asset values shown are fictional.*

## Adviser workflows

| Area | What you can do |
| --- | --- |
| **Adviser Home** | Review priority actions and scheduled meetings. See portfolio trends when recorded valuation history is available. |
| **Clients and portfolios** | Maintain client records and holdings, review allocation, and compare device and server totals for linked clients by currency. On desktop, preview CSV or TSV statement imports before committing reviewed rows to a server portfolio. |
| **Activity and decisions** | Keep track of client follow-ups and review activity, record decisions, and prepare internal reports. |
| **AI assistance** | Use the copilot for on-device summaries of recorded data. Choose **Send public question** to use a configured cloud provider for a public topic. The separate **AI Research** screen uses Gemini for public research. |
| **Document vault and recovery** | Keep PDF vault files on the device. Supported local workspace records use account-scoped protection, and cloud backups use a separate passphrase. |

AssetArray supports adviser decision-making. Firms and advisers remain responsible for suitability, investment decisions, and statutory obligations. Market quotes are for reference. Broker simulations use simulated fills. See the [data provenance notes](docs/data-provenance.md) and [claims policy](docs/claims-policy.md).

## Run locally

Use **Node.js 22** and a local or approved test **MongoDB replica set**.

```sh
npm ci
npm --prefix backend ci
```

Copy [`backend/.env.example`](backend/.env.example) to `backend/.env`. Set the MongoDB connection, authentication secrets, a test administrator, and the Expo web origin in `CORS_ORIGIN`. Configure provider keys on the backend for the AI or quote features you want to exercise.

Start the backend and frontend in separate terminals.

```sh
npm --prefix backend start
```

```sh
npm run web
```

Open the URL Expo prints. In the sign-in screen, use **Custom server connection** and enter `http://localhost:4000` if you kept the default backend port.

## Verify a build

```sh
npm run typecheck
npm test
npm run build:web
node scripts/check-web-secrets.js
```

GitHub CI also bundles Android and runs a backend release smoke test against an isolated MongoDB replica set. The [release verification record](docs/release-verification.md) lists the revisions and environments covered. See the [staging runbook](docs/assetarray-staging-verification.md) for hosted checks.

## License

[MIT](LICENSE)
