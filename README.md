# RideGuard Backend

NestJS backend for RideGuard.

Before changing code or deploying, read the [deployment checklist](docs/deployment-checklist.md).
AI assistants must also follow [AGENTS.md](AGENTS.md).

## Quick start

Use Node.js 22.x. Configure local credentials using the
[environment guide](docs/environment.md), then run:

```sh
npm ci
npm run dev
```

In PowerShell, use `npm.cmd` if script policy blocks `npm`.

## Working with an agent

Give the agent a ticket or concrete outcome and acceptance criteria. Follow the
[agent workflow](docs/agent-workflow.md) for context, implementation, review,
verification and handoff.

- **Implement:** “Implement ticket 1; follow its spec and acceptance criteria.”
- **Review:** “Run pre-test-review on this feature.” The
  [review skill](.agents/skills/pre-test-review/SKILL.md) reports findings.
- **Verify:** follow the [deployment checklist](docs/deployment-checklist.md).
  A review verdict alone does not establish that tests or CI passed.

## Documentation

- [Documentation index](docs/README.md) - choose guides by the area being changed.
- [Contributing](CONTRIBUTING.md) - setup, module generation and PR conventions.
- [Agent instructions](AGENTS.md) - repository rules and available skills.

Keep this README under 200 lines; put detailed guidance in the linked documents.
