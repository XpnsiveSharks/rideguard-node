---
name: pre-test-review
description: Review RideGuard Node changes before testing or commit for bugs, authorization, Firestore cost, alert and SOS reliability, and location privacy. Report confirmed findings without editing code.
---

# Pre-test review

Review backend work before the developer tests it. Follow the repository's `AGENTS.md` and [deployment checklist](../../../docs/deployment-checklist.md). This is a review, not permission to fix, commit, deploy, or contact external services.

## Scope and context

- Honor a named feature, ticket, file list, or request to review only this session's work.
- Otherwise review the branch since its merge base with `origin/development`, including staged, unstaged and untracked source and test files:

  ```sh
  git merge-base origin/development HEAD
  git diff <merge-base-sha>
  git status --short
  ```

- Read relevant untracked files explicitly; `git diff` omits them. Do not read secrets or generated artifacts as review inputs.
- If the base ref is unavailable, state the limitation and review local changes; do not silently choose another branch or fetch without need.
- Read changed files in full and trace affected callers, guards, repositories, mappers, publishers and test mocks. Account for existing protections before reporting an issue.
- Read the ecosystem glossary at `../RideGuard-Documentations/GLOSSARY.md` when repositories are side by side, and the applicable feature spec/ticket. Use Alert consistently.
- Read relevant guides in `docs/`, especially inference deduplication, SOS delivery, settings, device ownership, Ably and throttling when those areas change. Verify contracts against current code if a guide disagrees.
- Review mobile or firmware only when requested, following that repository's instructions. A backend review can flag an API compatibility risk without expanding into a mobile implementation.

## A. Authentication, ownership and privacy

- Trace `FirebaseAuthGuard` registration and public-route exceptions. Preserve verified-email and scheduled-account-deletion checks; check any deliberate deletion exception.
- Use the verified token UID for account operations. A request UID, device ID, installation ID or alert ID is not proof of ownership. Trace camera/device ownership for reads, mutations, media access, SOS lookups and realtime delivery.
- Check service-key and device-token paths against their intended trust boundary; ensure public routes still enforce the authentication they require.
- Inspect DTO classes through the actual `AppValidationPipe`. Whitelisting does not protect raw objects or `any`; implicit conversion can change string booleans and numbers. Check malformed IDs, finite numeric ranges, unknown fields and mass assignment.
- Check role guards and Ably channel capabilities/recipients for cross-account access. Firebase Admin SDK access must be authorized by backend code; do not assume client Firestore rules protect it.
- Keep tokens, credentials, contact details, precise coordinates and sensitive media out of unnecessary responses and logs. Error messages can contain provider payloads or secrets.
- Assess throttling and bounded per-account growth for costly routes. Verify the actual proxy/tracker configuration and scope; do not assume the default IP bucket is per account.

## B. Firestore correctness and cost

- All transaction reads precede writes. Transaction callbacks may retry: external sends, publications and other non-transactional side effects belong outside them.
- Trace concurrent updates, duplicate requests, missing documents and old document shapes. Check atomic preconditions, version conflicts, no-ops, merge semantics, and preservation of unrelated profile fields.
- Where authorization can change during a write, check it in the write transaction or demonstrate equivalent protection. A cached setting alone cannot authorize location uploads after revocation.
- Distinguish capture/event time, processing time and server timestamps. Verify Date/Timestamp conversions, units, invalid dates, future times and inclusive/exclusive boundaries.
- TTL cleanup is asynchronous. Eligibility checks must exclude logically expired data when the contract requires it. Do not assume a TTL policy exists because a document has an expiry field.
- Check queries for account scoping, pagination, limits, indexes, N+1 reads, repeated scans and read amplification. Check scheduled work for bounded batches, overlapping workers and restart behavior.
- Estimate reads/writes per new route or changed hot path from actual branches, including retries and fan-out. Label estimates and unknowns; do not invent billing measurements or require caching where it would weaken correctness.

## C. Alert, realtime and SOS reliability

- For inference changes, preserve event deduplication, camera/threat cooldowns, confirmation rules and timestamp ordering defined in [the inference guide](../../../docs/inference-alert-deduplication.md). Trace duplicate, conflicting, stale, negative and out-of-order events.
- Follow alert fields through entity, persistence mapper, API mapper, response envelope and Ably payload. Check compatibility with existing clients and legacy stored documents, including optional fields.
- Confirm that alert updates such as seen, archived or false-alarm changes preserve unrelated evidence and saved location.
- Trace persistence versus push/Ably/SMS/email failures. Report whether a failure leaves a saved-but-undelivered record, causes duplicate sends, blocks another channel or prevents a retry. Judge behavior against the feature's delivery contract rather than assuming every side effect should be fire-and-forget.
- For SOS worker changes, read [the worker guide](../../../docs/sos-delivery-worker.md). Check persisted scheduling, leases, retries, revisions and recovery across multiple instances and restarts. Distinguish provider acceptance from actual delivery.
- Check missing provider configuration and timeouts without sending real notifications. A required environment variable must agree with startup validation and deployment setup.

## D. Alert location, when touched

Read the approved `../RideGuard-Documentations/spec/paired-phone-alert-location.md` and the ticket under review. Use these rules only for relevant implemented behavior; do not report future tickets as missing functionality.

- Tracking defaults off and is independent of SOS/contact sharing. Explicit phone replacement, same-account disable from another phone, version conflicts and revocation must match the approved contract.
- Authorization uses enabled state, designated installation and configuration revision from authoritative state. Disable/re-enable and replacement invalidate old capture sessions; preserve unrelated profile data and historical snapshots.
- Ingestion validates coordinates, capture time and accuracy where provided, rejecting future/stale fixes as specified. Check duplicate uploads, stale offline retries and bounded retention.
- At alert creation, select the newest authorized fix at or before the alert event time within the approved freshness window. Never substitute a later fix or the viewer's current position, backfill old alerts, or mutate saved coordinates.
- Missing location or a failed lookup must not prevent alert creation/delivery. Location must belong to the camera owner's account, and absent snapshots must remain compatible with older alerts and clients.

## E. Tests, wiring and review method

- Confirm each finding with a reachable code path and concrete trigger. Separate demonstrated defects from questions and speculative risks. Verify unfamiliar SDK behavior against installed code or authoritative docs when needed.
- Search affected callers and test mocks when shared dependencies change. Typed mocks should model the real guard, transaction, Timestamp and response behavior; casts or serialized in-memory transactions can conceal integration gaps.
- Check focused coverage for changed authorization, ownership, validation, concurrency, retry and time boundaries. Do not claim in-memory tests prove live Firestore indexes or transaction behavior.
- Check Nest module imports/providers/exports, API prefix/envelope, configuration validation and additive rollout compatibility.
- Check changed code against existing organization and formatting conventions. Style observations are informational unless they cause a functional problem. There is no Huni `check:layout` command here; do not run broad auto-fixing lint/format commands during a review.
- Reuse verification results only when they apply to the same code, and state what was actually run. A standalone review need not install dependencies or run the complete suite. Full implementation handoff still requires Node 22, `npm ci`, `npm test -- --runInBand` and `npm run build` per the deployment checklist. Use `npm.cmd` on Windows if needed.
- Do not mutate production data, send real notifications or deploy to validate a finding. Mark checks needing an emulator, provider sandbox or device as unverified.

## Report and stopping point

Report confirmed findings in descending severity: **High**, **Medium**, **Low**. High includes cross-account exposure, data loss or broken alert/SOS behavior with a demonstrated trigger; assess performance against actual bounds and usage. Keep style notes separate as **Info**.

Choose the verdict using the following rules:

- **Fix before testing:** at least one unresolved high or medium finding. Low findings remain visible but do not prevent readiness. Informational style notes do not change the verdict.
- **Needs a decision:** no unresolved high/medium finding already requires a fix, but a material product or contract decision prevents assessing readiness. When fixes and decisions are both pending, use Fix before testing and list the decisions too.
- **Ready to test:** no unresolved high/medium findings or material decisions. This may include low findings and explicitly accepted tradeoffs.
- An accepted high/medium tradeoff may allow readiness only when the user's acceptance and reason apply to the current behavior and scope. Keep its severity, impact and acceptance reason visible under Accepted decisions. Do not silently drop it or carry acceptance to changed behavior. The reviewer cannot accept risks on the user's behalf.

These verdicts describe review readiness; they neither prohibit running test commands nor override tests, CI or deployment checks.

### Standard response format

Write for a reader deciding what to do next. Use plain language, short paragraphs and light emoji use alongside text labels; never use an emoji alone to convey severity or status. Use bold labels to separate the following parts, omitting empty optional parts:

1. **Verdict and purpose:** Lead with **✅ Ready to test**, **🛠️ Fix before testing**, or **❓ Needs a decision**, using the rules above. State whether blocking findings exist and briefly explain what the reviewed ticket/change is for. Identify the branch/commit and included local or untracked changes.
2. **🔎 Findings:** List confirmed findings in descending severity, with **High**, **Medium** or **Low** written explicitly. For each, explain the concrete trigger, what goes wrong and why it matters; include a clickable file/line and a **Recommended action**. Say “No confirmed findings” when appropriate. Keep **📚 Info** documentation/style improvements separate and clearly advisory.
3. **💾 Firestore cost:** Include a compact estimated reads/writes table when a route is new or a cost issue exists. State assumptions, retries, guard overhead and fan-out where relevant; do not present estimates as measured billing.
4. **🤝 Accepted decisions:** Preserve relevant accepted tradeoffs, including severity, impact and the user's acceptance reason. Do not present them as unresolved defects.
5. **🧪 What was verified:** List actual checks and results, material checks not run, and whether files were changed during review. Distinguish focused tests from the full suite, build, live integration and deployment evidence.
6. **➡️ Suggested next steps:** Give a short numbered sequence of concrete actions and their purpose. Distinguish required fixes from optional improvements; low/info items must not become blockers. Include relevant test targets and any remaining verification before handoff. Suggested fixes remain recommendations, not authorization to edit.

Keep the report proportional to the change. When using **Ready to test**, explain briefly that this is a review verdict and does not mean deployment checks are complete.

Deliver review results in chat only. Do not automatically create report files or append findings to tickets. Updating a ticket's delivery status is a separate workflow responsibility, not an automatic review side effect.

Report findings without editing source or applying fixes. When this skill is invoked only for review, stop after the report; a suggested fix is not approval to apply it. If the user already authorized implementation or fixes in the current task, follow that scope and authorization rather than inventing another approval requirement. This skill adds no Git hook or deployment gate.
