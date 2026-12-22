# Backend instructions for AI agents

Domain terms are defined once, for every repository, in the ecosystem glossary: `GLOSSARY.md` at the root of the `RideGuard-Documentations` repository, or `../RideGuard-Documentations/GLOSSARY.md` when the repositories sit side by side. Read it before naming a type, field, route or event. If the code disagrees with the glossary, resolve it within the task's scope; do not introduce a second word for the same thing. If the glossary is unavailable, report that limitation rather than inventing terms.

## Start here

- Inspect `git status --short` before editing. Preserve unrelated changes and stashes; do not restore stashed work unless requested.
- Read the requested ticket/spec and its acceptance criteria. Shared specs and tickets live in `../RideGuard-Documentations/spec/` and `../RideGuard-Documentations/tickets/` when checked out side by side.
- Use [the documentation index](docs/README.md) to select context for the affected area; do not load every guide by default.
- Follow [the agent workflow](docs/agent-workflow.md) for implementation, review, verification and handoff. Respect planning-only requests and existing authorization.

## Implementation rules

1. Read [the deployment checklist](docs/deployment-checklist.md) before changing backend code or tests.
2. When changing a shared guard or service, search for its callers and test mocks. Update affected mocks and keep authentication and ownership checks intact.
3. Use typed mocks where possible. Do not use broad type casts to hide missing methods or weaken tests to make CI pass.
4. Before handing off code, run the checklist's tests and production build. Report the actual results and any checks you could not run. Documentation-only changes need link and diff checks.
5. Do not bypass failed checks, skip failing tests, or change deployment gates to ship a fix.
6. Preserve Firebase authentication, account ownership and Firestore transaction guarantees. Check API/persistence/realtime mappers when a field changes, including compatibility with existing documents and clients.
7. Add or update focused tests for changed behavior and relevant failure boundaries. Follow existing patterns and keep edits scoped to the task; avoid broad auto-fixing lint or formatting runs.
8. Update affected contract/setup guides alongside behavior changes. Keep `README.md` under 200 lines and use links for detailed guidance.

## Repo skills

- Use [pre-test-review](.agents/skills/pre-test-review/SKILL.md) when asked to review current backend changes for bugs, security, Firestore cost, or readiness to test. It reports findings without editing code and does not replace the deployment checklist.
