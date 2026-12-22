# Contributing to RideGuard Backend

This guide covers how to get the project running, how the code is organized, and
how to scaffold new feature modules with `gen:module`.

Read the [deployment checklist](docs/deployment-checklist.md) before changing code or tests.
AI assistants must also follow [AGENTS.md](AGENTS.md).

## Requirements

- Node.js 22.x (matches GitHub Actions)

## Getting started

```bash
npm ci
npm run dev       # watch mode; PORT is configured in .env
```

Every feature lives under `src/modules/<feature>/`. Keep controllers thin —
routing, validation, and shaping the response — and put the actual logic in the
service.

## Generating a new module

Don't hand-create the three files. Use the generator:

```bash
npm run gen:module -- rides
```

That runs the Nest CLI three times behind the scenes and produces:

```
CREATE src/modules/rides/rides.module.ts
CREATE src/modules/rides/rides.controller.ts
CREATE src/modules/rides/rides.service.ts
UPDATE src/app.module.ts
```

The `UPDATE` line matters: the Nest CLI **automatically imports the new module
into `app.module.ts`** for you, so there's no manual wiring step. The generated
module already declares its own controller and provider:

```ts
@Module({
  controllers: [RidesController],
  providers: [RidesService],
})
export class RidesModule {}
```

### Naming

Use kebab-case for multi-word features:

```bash
npm run gen:module -- ride-history
```

The name is used verbatim for the folder and filenames, so `ride_history`
would give you `ride_history.module.ts`. Class names are always PascalCase
regardless (`RideHistoryModule`). Stick to kebab-case so the tree stays
consistent.

## Branching and commits

- Branch off `development`, not `main`.
- Name branches `feat/<short-description>` or `fix/<short-description>`.
- Write [Conventional Commits](https://www.conventionalcommits.org/):
  `feat: add ride cancellation endpoint`, `fix: handle expired tokens`,
  `chore: bump nest to 11.1`.

## Before opening a PR

- [ ] [Deployment checklist](docs/deployment-checklist.md) completed, including the production build
- [ ] Changed code follows existing formatting and organization; avoid broad auto-fixing `npm run lint` / `npm run format` runs
- [ ] No stray `console.log` or commented-out code
- [ ] PR targets `development` and describes what changed and how to test it

For agent-assisted work, follow the [agent workflow](docs/agent-workflow.md).
Use the [documentation index](docs/README.md) to find the relevant feature guide.

## Suggested VScode extensions

- Prettier - Code formatter (prettier.io)
