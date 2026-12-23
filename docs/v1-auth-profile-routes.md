# V1 Routes

These routes use URI versioning. With the default `API_VERSION=1`, every path
below is mounted under `/v1`.

Default local base URL:

```text
http://localhost:5565/v1
```

## Shared Behavior

Protected routes require a Firebase ID token because `FirebaseAuthGuard` is
registered globally. The credential routes below are public.

```http
Authorization: Bearer <firebase-id-token>
```

## POST /v1/auth/register

Creates an unverified Firebase email/password user, stores a hashed 6-digit
verification code in Firestore, and emails the plaintext code via Nodemailer.
No RideGuard profile is created until verification. Register does **not** return
an `idToken`; verification uses the emailed code as the auth factor.

```json
{
  "username": "jane.driver",
  "email": "jane@gmail.com",
  "password": "Password1"
}
```

Returns `202` with `{ "email": "jane@gmail.com" }` in `data`. Usernames are
case-insensitive, 3–24 characters, and use only letters, numbers, periods, or
underscores. Gmail is required. Passwords need at least eight characters, one
letter, and one number.

## POST /v1/auth/verification/verify

Public. Accepts the emailed 6-digit code. On success, sets Firebase
`emailVerified = true` via the Admin SDK, creates the RideGuard profile from the
pending registration, and deletes the single-use code document.

```json
{
  "email": "jane@gmail.com",
  "code": "123456"
}
```

Returns `200` with `{ "uid", "email" }` in `data`.

| Status | Reason |
| ------ | ------ |
| `400`  | Wrong or expired code, or registration no longer pending. |
| `409`  | Email is already verified. |
| `429`  | Too many wrong attempts (code invalidated; request a new one). |

Expiry is enforced at verify time against `expiresAt`
(`VERIFICATION_CODE_TTL_MINUTES`, default 10). The repo’s `firestore.indexes.json`
has no TTL field policies, so there is no Firestore TTL policy for this
collection.

## POST /v1/auth/verification/resend

Public. Invalidates any prior code for the user and emails a new one. Enforces
a server-side cooldown (`VERIFICATION_RESEND_COOLDOWN_SECONDS`, default 60) in
addition to the route `@Throttle`.

```json
{
  "email": "jane@gmail.com"
}
```

Returns `200` with `{ "email" }` in `data`.

| Status | Reason |
| ------ | ------ |
| `409`  | Email is already verified. |
| `429`  | Cooldown not elapsed, or global throttle. |

## POST /v1/auth/login

Public credential verification. With another `API_VERSION`, replace `/v1` with
that version's prefix. No bearer token is required.

| Field | Required | Behavior |
| --- | --- | --- |
| `identifier` | Yes, string | Trimmed and lowercased. Contains `@`: used as an email; otherwise resolved through an existing username mapping. |
| `password` | Yes, string | Forwarded to Firebase exactly, including whitespace, case and Unicode characters. Login adds no registration password-strength rules. |

```json
{
  "identifier": "jane.driver",
  "password": "Password1"
}
```

Email login supports Gmail and non-Gmail addresses, including existing Google
accounts with a password already linked through Firebase. Username login works
only when a mapping already exists; login does not create one. Gmail-only
validation on registration and Forgot password does not restrict email login,
and successful non-Gmail login does not imply this API supports non-Gmail recovery.

The current application validation pipe forbids extra fields and rejects missing,
null and array values with HTTP `400`. Its implicit conversion can turn numbers,
booleans and objects into strings before DTO validation. Clients should send JSON
strings; do not assume all non-string JSON values return `400`. Empty strings
have no DTO length restriction and still go through username/credential checks.
These are existing compatibility behaviors, not new validation rules.

Successful Firebase credential verification followed by a verified Admin user
record returns HTTP `200`:

```json
{
  "success": true,
  "message": "Request completed successfully",
  "data": {
    "uid": "original-firebase-uid",
    "email": "jane@example.org"
  },
  "timestamp": "2026-12-22T00:00:00.000Z"
}
```

`data.uid` and `data.email` come from Firebase's successful credential result.
A Google account with a linked password keeps its original UID. Login does not
register users or create/reset profiles, onboarding, MPIN configuration, devices
or alerts. Existing UID-based records remain associated with the same account.
Email login has no Firestore access; username login reads its existing mapping.

The response contains no Firebase ID token or refresh token and does not establish
the mobile Firebase session. Mobile signs into Firebase separately. Public login
skips the authenticated lifecycle guard: it is not the protected setup preflight
and does not itself reject scheduled deletion. Protected requests retain their
own bearer-token, verified-email and lifecycle checks; use `/auth/me` for the
existing authenticated preflight.

| Status | Response and boundary |
| --- | --- |
| `400` | `message: "Validation failed"`, with `fields` identifying invalid or extra fields; credential verification has not run. |
| `401` | `message: "Invalid username/email or password."` for unresolved usernames, rejected credentials or incomplete credential results. Provider-specific credential errors are hidden. |
| `403` | After credentials succeed, an unverified Admin user record returns the contextual details below. |
| `429` | `message: "Too many requests, please try again later."`, with `Retry-After`; the throttler rejects before calling Firebase. |

Representative HTTP `403` body:

```json
{
  "success": false,
  "message": "Account email is not verified.",
  "statusCode": 403,
  "timestamp": "2026-12-22T00:00:00.000Z",
  "code": "ACCOUNT_UNVERIFIED",
  "email": "jane@example.org",
  "uid": "original-firebase-uid",
  "emailVerified": false
}
```

HTTP exceptions use `{ success: false, message, statusCode, timestamp, ...details }`.
Transport failures and other non-HTTP upstream exceptions use Nest's default
handling; this guide does not promise the same envelope for every provider outage.

Login overrides the global named `default` throttle to **10 requests per client
IP per 60,000 ms**, including rejected credentials and malformed requests. It is
a per-handler bucket, not an account limit or a cumulative limit across every
route. The global fallback (`THROTTLE_LIMIT`, default 100; `THROTTLE_TTL`, default
60,000 ms) applies to routes without overrides. `@Public()` skips authentication,
not throttling. The current storage is in process; these limits are not a shared
distributed quota. See [Throttler](throttler.md); deployed environment, proxy/IP
behavior and any gateway limits require separate verification.

Do not log passwords, provider credentials or Firebase session tokens. Regression
coverage uses synthetic pre-linked fixtures in
[the login HTTP suite](../src/modules/auth/auth-login.http.spec.ts); it does not
establish live-project provider linking or mobile interoperability. See
[B01 evidence and M03 handoff](../../RideGuard-Documentations/tickets/google-account-add-password/backend/01-verify-linked-account-login.md).

## POST /v1/auth/forgot-password

Accepts `{ "email": "jane@gmail.com" }` and returns `200` with the same generic
message whether the account exists or not. It is rate-limited by IP and email.

Firebase sends the password-reset link. The client or Firebase-hosted handler
applies that link and sets the new password. RideGuard has no reset OTP or
password-reset action-code endpoint.

## POST /v1/auth/change-password/request

Step 1 of the two-step password change flow. Authenticated. Verifies the current
password server-side via Firebase Auth REST `accounts:signInWithPassword` (email
from the Admin user record + current password + project Web API key). Never
trusts the client.

On success:
1. Generates a secure random 6-digit numeric verification code.
2. Hashes the code with SHA-256 (`code + uid + pepper`) and stores it in
   Firestore (`email_verification_codes/{uid}`) with `purpose: 'change_password'`,
   `attempts: 0`, and `expiresAt` (`VERIFICATION_CODE_TTL_MINUTES`, default 10 minutes).
3. Enforces server-side resend cooldown (`VERIFICATION_RESEND_COOLDOWN_SECONDS`, default 60s)
   in addition to the route `@Throttle(5 / 60s)`.
4. Dispatches the code to the user's verified email address via Nodemailer (`MailService`).
   Plaintext codes are never logged or returned in responses.

The request bearer token must be a valid Firebase ID token for an account with
`email_verified: true` and not scheduled for deletion.

### Request Body

| Field             | Type   | Required | Notes                                                    |
| ----------------- | ------ | -------- | -------------------------------------------------------- |
| `currentPassword` | string | Yes      | Current account password; verified via Identity Toolkit. |

```json
{
  "currentPassword": "Password1"
}
```

### Success Response (200)

Message: `Verification code sent`

```json
{
  "success": true,
  "message": "Verification code sent",
  "data": {
    "success": true
  },
  "timestamp": "2026-10-30T00:00:00.000Z"
}
```

### Errors

| Status | Reason                                                                                   |
| ------ | ---------------------------------------------------------------------------------------- |
| `400`  | Validation failed (missing password) or user has no email address.                       |
| `401`  | Missing/invalid Firebase bearer token, or wrong `currentPassword` (`Invalid password.`). |
| `429`  | Resend cooldown active (`Verification code was recently sent. Try again later.`) or route throttle limit (5 / 60s). |

---

## POST /v1/auth/change-password/confirm

Step 2 of the two-step password change flow. Authenticated. Requires the current
password, the emailed 6-digit verification code, and the desired new password.

Execution order:
1. Rejects if `newPassword === currentPassword` (`400`).
2. Re-verifies `currentPassword` server-side via Firebase Auth REST (`401 Invalid password.`).
3. Verifies the single-use verification code in `email_verification_codes/{uid}`:
   - Must exist, be unconsumed, and have `purpose: 'change_password'` (`400 Invalid verification code.`).
   - Must not be expired against `expiresAt` (`400 Verification code has expired.`, deletes doc).
   - Attempts must not exceed `VERIFICATION_CODE_MAX_ATTEMPTS` (5). If exceeded, deletes doc and returns `429 Too many verification attempts. Request a new code.`.
   - On hash mismatch, increments attempt counter (or invalidates and returns `429` if limit reached).
4. Updates password via Firebase Admin SDK `updateUser({ password: newPassword })`.
5. Revokes refresh tokens via `revokeRefreshTokens(uid)`. Previously issued ID tokens are not guaranteed to stop working immediately; the normal guard uses `checkRevoked=false`.
6. Tries to mark the code consumed, then tries to delete it. Each cleanup failure is swallowed independently.

### Request Body

| Field             | Type   | Required | Notes                                                                 |
| ----------------- | ------ | -------- | --------------------------------------------------------------------- |
| `currentPassword` | string | Yes      | Current account password; verified via Identity Toolkit.              |
| `code`            | string | Yes      | Exactly 6 numeric digits received via email.                          |
| `newPassword`     | string | Yes      | At least 8 characters, one letter, and one number (same as register). |

```json
{
  "currentPassword": "Password1",
  "code": "123456",
  "newPassword": "Password2"
}
```

### Success Response (200)

Message: `Password changed successfully`

```json
{
  "success": true,
  "message": "Password changed successfully",
  "data": {
    "success": true
  },
  "timestamp": "2026-10-30T00:00:00.000Z"
}
```

### Errors

| Status | Reason                                                                                                 |
| ------ | ------------------------------------------------------------------------------------------------------ |
| `400`  | Validation failed, new password equals current, invalid code, expired code, or confirm without prior request. |
| `401`  | Missing/invalid Firebase bearer token, or wrong `currentPassword` (`Invalid password.`).               |
| `429`  | Too many wrong code attempts (limit 5) or request exceeded the route throttle limit (5 / 60s).         |

Wrong current password uses **401** `UnauthorizedException` with message
`Invalid password.`, matching `POST /auth/delete-account`. Weak `newPassword`
values that fail class-validator return `400` with the standard `fields` shape;
Admin SDK password-rule violations are left unwrapped (same as register).

After a successful change, previously issued refresh tokens no longer work.
Clients must sign in again with the new password to obtain fresh credentials.

### Mobile M04: request, confirm and recovery boundaries

Both endpoints return HTTP `200` with the success envelopes above; neither
returns a challenge ID, expiry or resend timing fields. Resend uses the request
endpoint again with `currentPassword`. The configured values are
`VERIFICATION_CODE_TTL_MINUTES` (default 10),
`VERIFICATION_RESEND_COOLDOWN_SECONDS` (default 60) and
`VERIFICATION_CODE_MAX_ATTEMPTS` (default 5). Verify deployment values separately.
Current-password verification occurs before the resend cooldown check.

Both routes use the token UID, fetch that user's Admin email and require the
password-verification result's UID to match. They retain the verified-email and
scheduled-deletion guards (`401` and `403` respectively). They do not offer a
first-password setup path for a Google-only account. Password strings are
forwarded unchanged, including whitespace and Unicode. The new-password DTO
shares registration's minimum eight characters, ASCII-letter and digit rules.
The code must be exactly six ASCII digits. Application implicit conversions
still apply; clients should send strings. Extra fields, including a UID or a
password-confirmation field, are rejected by validation.

Each route has a separate IP throttle bucket of five requests per 60,000 ms,
including failures. This overrides the named global fallback rather than adding
a second cumulative global bucket. Exhaustion returns HTTP `429` with
`Retry-After`. See [Throttler](throttler.md) for configuration; current storage is
in process and proxy/IP behavior requires deployed validation.

The code is read only from the authenticated UID's document. Wrong purpose,
missing or already-consumed codes return `400 Invalid verification code.`.
Expiry deletes the code best effort and returns `400 Verification code has
expired.`. Wrong codes increment attempts; reaching the configured limit deletes
the code best effort and returns `429 Too many verification attempts. Request a
new code.`. A code from another UID cannot authorize this account.

These operations are sequential, not one transaction. The current implementation
does not claim atomic single-use enforcement for concurrent confirms or resends.
Normal successful cleanup prevents sequential reuse. Failure outcomes:

| Boundary | Existing outcome and client implication |
| --- | --- |
| Email dispatch fails | A new code record can exist with `lastSentAt=null`; request fails and no password changes. Do not infer delivery from the stored record. |
| Password update rejects | Revocation and code cleanup are not reached. No success is returned; a provider/transport failure alone is not proof that a remote mutation never happened. |
| Revocation rejects after update succeeds | Request can return `500` after the password changed; code cleanup is not reached. Old-password retry fails credential verification. |
| Consumption write fails, deletion succeeds | Success is returned and the code is gone. |
| Deletion fails, consumption succeeds | Success is returned; retained consumed code is rejected. |
| Both cleanup operations fail | Success is returned but an unconsumed code may remain until expiry or replacement; do not claim guaranteed single-use cleanup. |
| Response is lost | The client cannot tell which steps completed. Do not blindly repeat the mutation or assume the old password still works. |

After an uncertain result, re-establish Firebase sign-in using the intended new
password, then confirm backend access with `/auth/me`. If authentication cannot
be restored, offer an explicit sign-in/recovery route rather than automatically
replaying confirmation. Google sign-in remains an option for an already linked
account. Backend Forgot password currently supports Gmail only. A successful
password update only changes `password` for that UID; no provider unlink or
profile/onboarding reset is performed. Real Google sign-in/provider retention
must still be checked against the configured Firebase project in M03.

HTTP exceptions retain `{ success: false, message, statusCode, timestamp,
...details }`; validation adds `fields`. Non-HTTP provider/persistence failures
use existing Nest server-error handling, not a guaranteed custom envelope. Never
log passwords, codes or tokens. Fixture-based journey and failure coverage lives
in [the password-change HTTP suite](../src/modules/auth/auth-password-change.http.spec.ts).

## GET /v1/auth/me

Returns user identity fields from the verified Firebase ID token.

### Request

No request body.

### Success Response

Message: `User profile retrieved successfully`

```json
{
  "success": true,
  "message": "User profile retrieved successfully",
  "data": {
    "uid": "firebase-user-id",
    "email": "user@example.com",
    "emailVerified": true,
    "name": "Jane Driver",
    "picture": "https://example.com/profile.jpg"
  },
  "timestamp": "2026-08-25T00:00:00.000Z"
}
```

### Errors

| Status | Reason                                      |
| ------ | ------------------------------------------- |
| `401`  | Missing or invalid Firebase bearer token.   |
| `429`  | Request exceeded the global throttle limit. |

## GET /v1/auth/is-old-user

Returns `true` when the user has a profile.

### Request

No request body.

### Success Response

```json
{
  "success": true,
  "message": "User status retrieved successfully",
  "data": true,
  "timestamp": "2026-08-30T14:13:11.547Z"
}
```

### Errors

| Status | Reason                                      |
| ------ | ------------------------------------------- |
| `401`  | Missing or invalid Firebase bearer token.   |
| `429`  | Request exceeded the global throttle limit. |

## GET /v1/auth/ably-token

Creates an Ably token request for the signed-in user. The request allows
subscribe access to that user's alerts and the shared button event channel.

### Errors

| Status | Reason                                    |
| ------ | ----------------------------------------- |
| `401`  | Missing or invalid Firebase bearer token. |
| `429`  | Request exceeded the global throttle limit. |

## POST /v1/auth/delete-account

Schedules the authenticated user's account for deletion after the configured
grace period. Requires the user's current account password. During the grace
period, normal authenticated access is blocked, but deletion status and
cancellation remain accessible.

### Request Body

| Field      | Type   | Required | Notes                                    |
| ---------- | ------ | -------- | ---------------------------------------- |
| `password` | string | Yes      | Current account password to authenticate |

```json
{
  "password": "Password1"
}
```

### Success Response (200)

```json
{
  "success": true,
  "message": "Account deletion scheduled successfully",
  "data": {
    "scheduled": true,
    "deletionScheduledAt": "2026-11-24T16:00:00.000Z"
  },
  "timestamp": "2026-10-25T16:00:00.000Z"
}
```

### Errors

| Status | Reason                                    |
| ------ | ----------------------------------------- |
| `400`  | Validation failed (missing password).     |
| `401`  | Missing token, invalid token, or wrong password. |
| `429`  | Request exceeded the throttle limit.      |

## POST /v1/auth/delete-account/cancel

Cancels a pending account deletion request within the grace period window,
clearing the scheduled deletion flag and re-enabling the user account.

### Request

No request body. Requires `Authorization: Bearer <token>`.

### Success Response (200)

```json
{
  "success": true,
  "message": "Account deletion cancelled successfully",
  "data": {
    "scheduled": false
  },
  "timestamp": "2026-10-25T16:00:00.000Z"
}
```

### Errors

| Status | Reason                                    |
| ------ | ----------------------------------------- |
| `401`  | Missing or invalid Firebase bearer token. |
| `429`  | Request exceeded the throttle limit.      |

## GET /v1/auth/delete-account/status

Returns the current account deletion status and scheduled deletion timestamp (if active)
for the authenticated user. Accessible even while account deletion is pending.

### Request

No request body. Requires `Authorization: Bearer <token>`.

### Success Response (200)

When scheduled:

```json
{
  "success": true,
  "message": "Account deletion status retrieved successfully",
  "data": {
    "scheduled": true,
    "deletionScheduledAt": "2026-11-24T16:00:00.000Z"
  },
  "timestamp": "2026-10-25T16:00:00.000Z"
}
```

When not scheduled:

```json
{
  "success": true,
  "message": "Account deletion status retrieved successfully",
  "data": {
    "scheduled": false,
    "deletionScheduledAt": null
  },
  "timestamp": "2026-10-25T16:00:00.000Z"
}
```

### Errors

| Status | Reason                                    |
| ------ | ----------------------------------------- |
| `401`  | Missing or invalid Firebase bearer token. |
| `429`  | Request exceeded the throttle limit.      |

## POST /v1/profile/personal-info

Creates a profile document for the authenticated Firebase user. The user ID,
email, and profile image URL come from the verified Firebase token.

### Request Body

| Field                    | Type   | Required | Notes                                                           |
| ------------------------ | ------ | -------- | --------------------------------------------------------------- |
| `first_name`             | string | Yes      | Must be a non-empty string after trimming.                      |
| `last_name`              | string | Yes      | Must be a non-empty string after trimming.                      |
| `phone_number`           | string | Yes      | Must be a non-empty string after trimming.                      |
| `brand`                  | string | Yes      | Vehicle brand; must be non-empty after trimming.                |
| `model`                  | string | Yes      | Vehicle model; must be non-empty after trimming.                |
| `plate_number`           | string | Yes      | Vehicle plate number; must be non-empty after trimming.         |
| `color`                  | string | Yes      | Vehicle color; must be non-empty after trimming.                |
| `contact_name`           | string | No       | Emergency contact name.                                         |
| `emergency_phone_number` | string | No       | Emergency contact phone number.                                 |
| `relationship`           | string | No       | Must be one of the supported relationship values when provided. |

Supported `relationship` values:

```text
Parent
Child
Sibling
Spouse
Partner
Friend
Colleague
Mentor
Student
Other
```

Example:

```json
{
  "first_name": "Jane",
  "last_name": "Driver",
  "phone_number": "+15555550100",
  "brand": "Honda",
  "model": "Click 125",
  "plate_number": "ABC 1234",
  "color": "Red",
  "contact_name": "Alex Driver",
  "emergency_phone_number": "+15555550199",
  "relationship": "Sibling"
}
```

### Success Response

The controller returns no payload, so the response envelope contains an empty
`data` object.

```json
{
  "success": true,
  "message": "Request completed successfully",
  "data": {},
  "timestamp": "2026-08-25T00:00:00.000Z"
}
```

### Errors

| Status | Reason                                                                                      |
| ------ | ------------------------------------------------------------------------------------------- |
| `400`  | Request validation failed, required fields are blank, or `relationship` is unsupported.     |
| `401`  | Missing or invalid Firebase bearer token, or the verified token does not provide a user ID. |
| `422`  | A profile already exists for the authenticated user.                                        |
| `429`  | Request exceeded the global throttle limit.                                                 |

Validation error example:

```json
{
  "success": false,
  "message": "Validation failed",
  "statusCode": 400,
  "timestamp": "2026-08-25T00:00:00.000Z",
  "fields": {
    "first_name": "first_name must be a string"
  }
}
```

## PATCH /v1/profile/me

Updates editable profile fields for the authenticated user. The server derives
the profile document ID from the verified Firebase ID token; a client-supplied
UID is never accepted.

Editable JSON fields are optional: `first_name`, `last_name`, `phone_number`,
`brand`, `model`, `plate_number`, and `color`. Names and vehicle fields are
trimmed non-blank strings (maximum 80 characters for names/brand/model and 40
for plate/color). Phone numbers use the international format `+` followed by
8–15 digits (the leading `+` is optional). At least one field must be supplied
by the caller's request; unknown fields are rejected by the global validation
pipe.

Email is read-only, and `uid`, `role`, verification flags, and other protected
fields are not editable. The Firebase account email is never modified. Phone
updates currently do not require a confirmation code. The planned
account-bound, expiring phone confirmation challenge is intentionally disabled
in `ProfileService` until an email/SMS delivery service is available.

Success returns the updated profile in `data`. Invalid fields return `400` with
the standard `Validation failed`/`fields` shape; missing or invalid Firebase
credentials return `401`.

## POST /v1/profile/emergency-contact

Creates or updates emergency contact info for the authenticated Firebase user.

### Request Body

| Field                    | Type   | Required | Notes                                                           |
| ------------------------ | ------ | -------- | --------------------------------------------------------------- |
| `contact_name`           | string | No       | Emergency contact name.                                         |
| `emergency_phone_number` | string | No       | Emergency contact phone number.                                 |
| `relationship`           | string | No       | Must be one of the supported relationship values when provided. |

Supported `relationship` values:

```text
Parent
Child
Sibling
Spouse
Partner
Friend
Colleague
Mentor
Student
Other
```

Example:

```json
{
  "contact_name": "Alex Driver",
  "emergency_phone_number": "+15555550199",
  "relationship": "Sibling"
}
```

### Success Response

The controller returns no payload, so the response envelope contains an empty
`data` object.

```json
{
  "success": true,
  "message": "Request completed successfully",
  "data": {},
  "timestamp": "2026-08-25T00:00:00.000Z"
}
```

### Errors

| Status | Reason                                                                                      |
| ------ | ------------------------------------------------------------------------------------------- |
| `400`  | Request validation failed or `relationship` is unsupported.                                 |
| `401`  | Missing or invalid Firebase bearer token, or the verified token does not provide a user ID. |
| `429`  | Request exceeded the global throttle limit.                                                 |


## MPIN Routes

The MPIN system provides an authenticated secondary 4-digit PIN for sensitive in-app operations, unlock gating, and account protection. All MPIN routes require a verified Firebase ID token (`Authorization: Bearer <token>`).

### Security Architecture

- **Hashing**: Scrypt algorithm with 16-byte random salt and 64-byte derived key (`scrypt$<salt>$<hash>`). Verification uses constant-time `timingSafeEqual`.
- **PIN Length**: Exactly 4 numeric digits (`^\d{4}$`).
- **Lockout Policy**: 5 consecutive failed PIN attempts trigger a 15-minute lockout (`MPIN_LOCK_MS = 900,000 ms`). During lockout, attempts return `429 Too Many Requests` with `{ message: "MPIN is locked", retryAt: <unix-ms> }`.
- **Unlock Lifetime**: A successful unlock remains valid for 15 minutes (`MPIN_UNLOCK_MS = 900,000 ms`).
- **Grants & Challenges**: Single-use tokens bound to user ID, purpose, and 10-minute expiry (`MPIN_GRANT_MS = 600,000 ms`, `MPIN_CODE_MS = 600,000 ms`). Replay attempts are rejected with `401 Unauthorized`.
- **Code Limits**: 6-digit email challenges allow up to 5 verification attempts (`MPIN_CODE_ATTEMPT_LIMIT = 5`). Resend requires waiting at least 60 seconds (`MPIN_RESEND_MS = 60,000 ms`). A resend marks previous active challenges as replaced.
- **Rollout Status**: Frontend adapter `mpinApi.enabled` remains `false` until all error mappings and external email transports are connected.

---

### GET /v1/mpin/status

Returns current MPIN configuration, unlock status, remaining attempts, and lockout info.

#### Query Parameters (Optional)

| Parameter       | Type   | Description                                   |
| --------------- | ------ | --------------------------------------------- |
| `reason`        | string | Optional context: `'launch'`, `'resume'`, or `'expiry'`. |
| `inactiveForMs` | number | Optional observed client inactivity duration. |

#### Success Response (200)

```json
{
  "success": true,
  "message": "Request completed successfully",
  "data": {
    "configured": true,
    "requiresUnlock": false,
    "locked": false,
    "remainingAttempts": 5,
    "unlockExpiresAt": 1729605600000,
    "serverTime": 1729604700000,
    "emergencyAccessAllowed": false,
    "emergencyAlertIds": []
  },
  "timestamp": "2026-10-22T10:00:00.000Z"
}
```

*When locked, `locked: true`, `remainingAttempts: 0`, and `lockedUntil: <unix-ms>` are returned.*

#### Errors

| Status | Reason                                              |
| ------ | --------------------------------------------------- |
| `401`  | Missing or invalid Firebase ID token.               |
| `429`  | Rate limit exceeded.                                |

---

### POST /v1/mpin/setup

Configures a new 4-digit MPIN for the authenticated user. Rejects duplicate setup.

#### Request Body

```json
{
  "pin": "1234"
}
```

#### Success Response (201 / 200)

```json
{
  "success": true,
  "message": "Request completed successfully",
  "data": {
    "success": true
  },
  "timestamp": "2026-10-22T10:00:00.000Z"
}
```

#### Errors

| Status | Reason                                              |
| ------ | --------------------------------------------------- |
| `400`  | Validation failed (PIN is not exactly 4 digits).    |
| `401`  | Missing or invalid Firebase bearer token.           |
| `409`  | MPIN is already configured.                         |

---

### POST /v1/mpin/unlock

Verifies the user's 4-digit MPIN and establishes a 15-minute unlock window.

#### Request Body

```json
{
  "pin": "1234"
}
```

#### Success Response (200)

```json
{
  "success": true,
  "message": "Request completed successfully",
  "data": {
    "success": true
  },
  "timestamp": "2026-10-22T10:00:00.000Z"
}
```

#### Errors

| Status | Reason                                                                   |
| ------ | ------------------------------------------------------------------------ |
| `400`  | MPIN is not configured or PIN format is invalid.                         |
| `401`  | Incorrect MPIN (increments failed attempts).                             |
| `429`  | MPIN is locked due to 5 consecutive failures (`retryAt` timestamp sent). |

---

### POST /v1/mpin/change/authorize

Verifies the existing MPIN prior to initiating a PIN change, returning a short-lived `change-proof` grant token. Subject to attempt limits and lockout.

#### Request Body

```json
{
  "pin": "1234"
}
```

#### Success Response (200)

```json
{
  "success": true,
  "message": "Request completed successfully",
  "data": {
    "token": "base64url-grant-token",
    "expiresAt": 1729605300000,
    "serverTime": 1729604700000
  },
  "timestamp": "2026-10-22T10:00:00.000Z"
}
```

#### Errors

| Status | Reason                                              |
| ------ | --------------------------------------------------- |
| `400`  | MPIN is not configured or PIN format is invalid.    |
| `401`  | Incorrect MPIN.                                     |
| `429`  | Account is locked due to too many failed attempts.  |

---

### POST /v1/mpin/change/code

Consumes the `change-proof` authorization token and dispatches a 6-digit verification code to the account's registered email.

#### Request Body

```json
{
  "authorization": "base64url-grant-token"
}
```
*(Accepts either `"authorization"` or `"currentPinProof"`)*

#### Success Response (200)

```json
{
  "success": true,
  "message": "Request completed successfully",
  "data": {
    "challengeId": "36-hex-challenge-id",
    "maskedDestination": "u***@gmail.com",
    "expiresAt": 1729605300000,
    "resendAt": 1729604760000,
    "serverTime": 1729604700000
  },
  "timestamp": "2026-10-22T10:00:00.000Z"
}
```

#### Errors

| Status | Reason                                                                 |
| ------ | ---------------------------------------------------------------------- |
| `400`  | Missing authorization token.                                           |
| `401`  | Invalid, expired, or already-consumed authorization grant.            |
| `403`  | Registered email verification is required.                             |
| `503`  | MPIN email delivery is not configured.                                 |

---

### POST /v1/mpin/change/code/resend

Resends an active change code after the 60-second cooldown has passed. Marks previous code as replaced.

#### Request Body

```json
{
  "challengeId": "36-hex-challenge-id"
}
```

#### Success Response (200)

```json
{
  "success": true,
  "message": "Request completed successfully",
  "data": {
    "challengeId": "new-36-hex-challenge-id",
    "maskedDestination": "u***@gmail.com",
    "expiresAt": 1729605300000,
    "resendAt": 1729604760000,
    "serverTime": 1729604700000
  },
  "timestamp": "2026-10-22T10:00:00.000Z"
}
```

#### Errors

| Status | Reason                                              |
| ------ | --------------------------------------------------- |
| `400`  | Invalid, used, or replaced challenge.               |
| `429`  | Code cannot be resent yet (cooldown active).        |
| `503`  | MPIN email delivery is not configured.              |

---

### POST /v1/mpin/change/code/verify

Verifies the 6-digit email code and returns a single-use `change` grant.

#### Request Body

```json
{
  "challengeId": "36-hex-challenge-id",
  "code": "123456"
}
```

#### Success Response (200)

```json
{
  "success": true,
  "message": "Request completed successfully",
  "data": {
    "token": "base64url-change-grant-token",
    "expiresAt": 1729605300000,
    "serverTime": 1729604700000
  },
  "timestamp": "2026-10-22T10:00:00.000Z"
}
```

#### Errors

| Status | Reason                                                                   |
| ------ | ------------------------------------------------------------------------ |
| `400`  | Invalid challenge ID or code format.                                     |
| `401`  | Invalid or expired code (increments attempt counter).                   |
| `429`  | Too many code attempts (maximum 5 attempts reached).                     |

---

### POST /v1/mpin/change

Consumes the verified `change` grant and updates the account's MPIN. Clears any active unlock window or lockout.

#### Request Body

```json
{
  "authorization": "base64url-change-grant-token",
  "pin": "5678"
}
```

#### Success Response (200)

```json
{
  "success": true,
  "message": "Request completed successfully",
  "data": {
    "success": true
  },
  "timestamp": "2026-10-22T10:00:00.000Z"
}
```

#### Errors

| Status | Reason                                                              |
| ------ | ------------------------------------------------------------------- |
| `400`  | Invalid PIN format (must be 4 digits).                              |
| `401`  | Invalid, expired, reused, or wrong-purpose authorization grant.     |

---

### POST /v1/mpin/recovery/code

Initiates MPIN recovery for the authenticated user by dispatching a 6-digit recovery code to the registered email.

#### Request Body

*None.*

#### Success Response (200)

```json
{
  "success": true,
  "message": "Request completed successfully",
  "data": {
    "challengeId": "36-hex-challenge-id",
    "maskedDestination": "u***@gmail.com",
    "expiresAt": 1729605300000,
    "resendAt": 1729604760000,
    "serverTime": 1729604700000
  },
  "timestamp": "2026-10-22T10:00:00.000Z"
}
```

#### Errors

| Status | Reason                                              |
| ------ | --------------------------------------------------- |
| `401`  | Missing or invalid Firebase bearer token.           |
| `403`  | Registered email verification is required.          |
| `503`  | MPIN email delivery is not configured.              |

---

### POST /v1/mpin/recovery/code/resend

Resends the recovery code after the 60-second cooldown has passed.

#### Request Body

```json
{
  "challengeId": "36-hex-challenge-id"
}
```

#### Success Response (200)

```json
{
  "success": true,
  "message": "Request completed successfully",
  "data": {
    "challengeId": "new-36-hex-challenge-id",
    "maskedDestination": "u***@gmail.com",
    "expiresAt": 1729605300000,
    "resendAt": 1729604760000,
    "serverTime": 1729604700000
  },
  "timestamp": "2026-10-22T10:00:00.000Z"
}
```

#### Errors

| Status | Reason                                              |
| ------ | --------------------------------------------------- |
| `400`  | Invalid, used, or replaced challenge.               |
| `429`  | Code cannot be resent yet.                          |
| `503`  | MPIN email delivery is not configured.              |

---

### POST /v1/mpin/recovery/code/verify

Verifies the 6-digit recovery code and issues a single-use `reset` grant token.

#### Request Body

```json
{
  "challengeId": "36-hex-challenge-id",
  "code": "123456"
}
```

#### Success Response (200)

```json
{
  "success": true,
  "message": "Request completed successfully",
  "data": {
    "token": "base64url-reset-grant-token",
    "expiresAt": 1729605300000,
    "serverTime": 1729604700000
  },
  "timestamp": "2026-10-22T10:00:00.000Z"
}
```

#### Errors

| Status | Reason                                                                   |
| ------ | ------------------------------------------------------------------------ |
| `400`  | Invalid challenge ID or code format.                                     |
| `401`  | Invalid or expired code.                                                 |
| `429`  | Too many code attempts (limit of 5 attempts reached).                    |

---

### POST /v1/mpin/recovery/reset

Consumes the verified `reset` grant token to set a new 4-digit MPIN.

#### Request Body

```json
{
  "authorization": "base64url-reset-grant-token",
  "pin": "9876"
}
```

#### Success Response (200)

```json
{
  "success": true,
  "message": "Request completed successfully",
  "data": {
    "success": true
  },
  "timestamp": "2026-10-22T10:00:00.000Z"
}
```

#### Errors

| Status | Reason                                                              |
| ------ | ------------------------------------------------------------------- |
| `400`  | Invalid PIN format (must be 4 digits).                              |
| `401`  | Invalid, expired, reused, or wrong-purpose authorization grant.     |
