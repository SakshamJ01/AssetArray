# AssetArray storage classification

| Data | Storage | Protection |
|---|---|---|
| Desk PIN | Account-scoped device storage | Stores a salted verifier. Enrollment and unlock follow verified account sign-in. |
| Client roster and holdings, goals, market message, advisor messages, document references | Account-scoped application storage | Valid legacy records are encrypted after desk unlock. New saves use authenticated encryption bound to the account storage key. |
| Browser Vault PDFs | Account and client storage | Encrypted with the device key. PDF bytes stay on this device. |
| Saved sign-in session | Browser storage or native secure storage | Access and refresh tokens are encrypted under the device key before persistence. Startup verifies the session against the backend. |
| Restore journal and roster quarantine | Account-scoped application storage | New journals and quarantine are encrypted. Existing valid restore journals can still be replayed. |
| Cloud workspace backup | MongoDB | Opaque authenticated AA2 ciphertext for new backups. The user supplies a separate backup passphrase. Original formats remain readable where ownership and provenance are verified. |
| Market snapshots and preferences | Local application storage | Legacy caches and preferences use their existing formats. Device billing cache remains a display hint. |

The web key is non-extractable and stored in IndexedDB. This protects against passive inspection of browser storage values. Code executing on the same origin can use the device key. Native key storage uses SecureStore. The desk PIN is an app unlock factor. The device key is independent of the PIN and the cloud backup passphrase.

Valid account-scoped legacy data migrates on unlock. Malformed values and unscoped legacy records are preserved for recovery or ownership review. These retained values may still be plaintext. Keep the browser profile or device key when recovering device-only files.
