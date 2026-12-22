# Alert location settings

GET and PATCH `/settings/alert-location` require the existing Firebase bearer authentication (and configured API prefix). Responses use the standard response envelope. Account identity comes from the token; installation ID is not an authentication credential.

GET returns `{ enabled: false, designatedInstallationId: null, version: 0 }` when unset.

PATCH example:

```json
{ "action": "enable", "installationId": "phone-installation-id", "expectedVersion": 0 }
```

Actions:

- `enable`: select the caller installation if unset and enable tracking. A different existing designation returns 409; use confirmed replacement first.
- `disable`: disable from any installation signed into the same account; preserve designation and historical alert snapshots.
- `replace-phone`: explicitly select the caller installation, retaining the on/off preference. A disabled configuration still needs a separate enable request.

Installation ID must contain 1–128 ASCII letters, digits, underscores or hyphens. Reuse the mobile stable installation ID independently of push consent. `expectedVersion` must be an integer in 0..9007199254740990. A stale version returns 409; refresh and reconfirm. Current-version no-ops return the current configuration; real mutations increment version transactionally. Other accounts are scoped to their own UID.

Configuration is stored at `profiles/{uid}.alertLocationTracking` without modifying unrelated profile fields. Reads bypass settings caches. No public endpoint accepts a target UID or unrestricted settings object.

JSON types are strict: `expectedVersion` must be a number and `installationId` must be a string. Booleans and numeric strings are not converted into versions; numeric or boolean installation IDs are rejected with HTTP 400.

`AlertLocationService.assertCaptureAuthorized(uid, installationId, configurationVersion, transaction?)` provides an authoritative, uncached check for enabled state, designation and revision. Future ingestion must pass its write transaction to this helper before any writes to avoid a concurrent revoke/write race. Future alert creation must also check current enabled state and revision when selecting fixes. This ticket does not capture or ingest positions.

Logout does not clear backend settings. Later mobile work stops local capture and reconciles on login; remote disable/replacement is observed at reconciliation or a rejected upload. Never clear saved alert snapshots when disabling.
