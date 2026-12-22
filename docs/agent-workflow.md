# Agent workflow

Use this workflow for scoped backend work. [AGENTS.md](../AGENTS.md) contains the
repository rules; the [deployment checklist](deployment-checklist.md) defines
the required code verification. No extra approval step is implied by this guide.

## Establish the task

Read the user's requested outcome, ticket/spec and acceptance criteria. Preserve
planning-only boundaries. Ask for missing decisions only when they materially
affect the result; continue independent work where possible. Existing permission
to implement remains valid throughout the task.

Inspect the current branch, `git status --short` and relevant diffs before editing.
Keep unrelated work intact. Stashed changes are outside the working tree and
remain stashed unless the user requests restoration. Do not create commits,
pushes or deployments merely because implementation was requested.

When the repositories are side by side, shared context is at:

- `../RideGuard-Documentations/GLOSSARY.md`
- `../RideGuard-Documentations/spec/`
- `../RideGuard-Documentations/tickets/`

Use the [documentation index](README.md) to read only the relevant backend guides.
Trace the existing route/service/repository and its tests before designing a new
abstraction. State any missing spec or conflicting contract that affects the task.

## Implement a bounded change

Work against the ticket's acceptance criteria. Preserve verified Firebase
identity and ownership checks. For Firestore changes, consider atomicity,
transaction retries, read-before-write ordering, existing document shapes,
indexes and bounded query costs.

When changing a response or event, trace the field through persistence, entity,
API mapper, response envelope and realtime publisher. Keep deployed clients
compatible or document the required rollout order. Follow the existing module
patterns and [code organization guide](code-organization.md).

Update focused tests for changed behavior, including applicable auth, ownership,
validation, concurrency and failure cases. Search consumers and mocks when a
shared contract changes. Keep formatting limited to touched code and update
affected contract/setup guides in the same change.

## Review before testing

For a requested code review or readiness review, use
[pre-test-review](../.agents/skills/pre-test-review/SKILL.md). Name the feature or
files for a narrow review. By default it covers branch changes since the merge
base with `origin/development`, plus local and relevant untracked work.

The review reports confirmed findings and suggested fixes. A standalone review
stops at its report. If implementation or fixes are already authorized, continue
within that scope; do not ask the user to approve the same work again. Record
accepted decisions and unresolved findings clearly.

The skill is a manual agent workflow. There is no automatic pre-push review hook
or additional deployment gate provided by it.

## Verify the result

Run focused tests while developing as appropriate. Before handing off backend
code, follow the deployment checklist using Node 22.x:

```sh
npm ci
npm test -- --runInBand
npm run build
git diff --check
```

Use `npm.cmd` in PowerShell when script policy blocks `npm`. Report actual
summaries and failures, not just individual error logs. Do not skip failures or
weaken tests to make the checks pass. Reuse results only if they still apply to
the final code and dependencies.

For documentation-only changes, verify local links and `git diff --check`.
After changing the root README, count its lines and confirm there are fewer
than 200. Review untracked documents too; Git's ordinary diff check omits them.

Local tests do not establish live Firestore indexes, provider delivery or device
behavior. Identify relevant checks that remain unverified. Use test doubles or
an explicitly configured emulator for integration checks; do not send real SOS
messages or alter production data as incidental validation.

## Hand off clearly

Explain the resulting behavior, key files, acceptance criteria met, actual test
results and material limitations. Include unresolved review findings and any
deployment prerequisites. State whether the work is local, committed or deployed.

Update the ticket status in `RideGuard-Documentations` when that ticket is part
of the authorized work. Keep verification history in the ticket or PR; backend
guides should describe the current contract and setup.

Before a requested merge or deployment, confirm CI for the intended commit as
required by the deployment checklist. Do not claim CI passed from local results.
