# Raphael

## What this is

Raphael is a second brain for agents. It combines PARA and CODE to organize information as actionable notes rather than passive resources.

## Structure

- `apps/mobile` is the Expo frontend for Android and iOS and the primary way to use Raphael from a phone.
- `apps/backend` owns backend behavior, SQLite persistence, and canonical area/project operations.
- `apps/cli` provides local server startup and remote hierarchy commands through one `raphael` executable.
- `packages/` contains shared contracts, HTTP client, content conversion, filesystem trust, and TypeScript configuration.
- `apps/web` (coming next) is the web frontend for using Raphael outside the mobile clients.

## Rules

- Always start by reading:
  - `docs/engineering-guidance/README.md`
  - `docs/engineering-guidance/principles.md`
  - `docs/engineering-guidance/how-to-use.md`
  - `docs/adrs/README.md` (use it as an index; read only ADRs relevant to the task)
  - Additionally, make sure to read any relevant engineering guidance files before starting to code.
- Never hard-wrap prose in Markdown files. Keep each paragraph and list item on one source line.
- When a change adds or alters a CLI capability or a concept agents reason about, update the `raphael-docs` skill in `apps/cli/skill/` as [ADR 0010](docs/adrs/0010-agent-skill-scope.md) describes. Treat the skill content as documentation so skip any updates when the user asks to skip documentation.
- After code changes, run `pnpm check`. Each package has its own `check` command. Use `pnpm fix` to fix formatting issues.
- Run long-lived processes such as servers, Metro, and emulators as Isagi commands: `isagi commands run <name>` for the ones in `.isagi/config.yaml`, or `isagi commands spawn` for anything else. Stop the ones you started before finishing. To test the mobile app by hand, follow `docs/agent-manual-testing.md`.
- Do not run state-changing Git commands unless the user explicitly asks. Read-only Git commands such as diffs, status, and commit history are allowed.
- We have not launched yet, so prefer bold refactors for better maintainability and correctness over backwards compatibility.
- Never modify docs or AGENTS.md files unless explicitly instructed to by a human.
- Implementation plan must never worry about production packaged builds unless the human explicitly asks for it.
