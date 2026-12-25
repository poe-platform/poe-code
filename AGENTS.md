# Instructions

## Core Principles

- TDD is a MUST (only for code changes, not for configs)
- SOLID
- YAGNI, KISS

This is an internal repository. Work on `main`, commit completed changes without asking for confirmation, and push directly to `main` after the appropriate checks. Do not ask whether to commit or push. Create a branch only when explicitly requested. When the user asks to commit everything, include all pending source changes, not just files from the current task; omit generated build artifacts.

## github workflows

Do NOT write unit tests for github workflows
Use `npm run lint:workflows`

## Commits

- Follow Conventional Commits (`feat`, `fix`, `chore`, `docs`, `test`, `refactor`).

## Delivery

- Report local commits, verified remote-main delivery, and successful releases separately. A local commit is not a completed push; a completed push is not a verified release.
- Close validated issues when their fixes are verified on remote `main`, without waiting for the release.
- Continue with the next validated issue while CI runs. When releasing, keep monitoring through successful publication.

## Release

Each package tests its own implementation. SafeFS publication runs `test:release`: public imports, retained native seek, memory snapshots, quota publication, and installed Node/Worker package checks. Its full `test:unit` suite stays in package CI and development checks; do not rerun it for each matching aggregate release. SafeJS publication runs `test:release` for public execution, cancellation and budgets, snapshot recovery, and module/capability ownership, plus portable package checks; generation, type checks, build/lint, and installed-runtime checks remain required. Its full `test:unit` suite stays in package CI and development checks. Safe Bash releases run `test:release`: small pipeline/redirection, plugin ownership, and filesystem runtime identity checks, followed by the installed-package checks below. Command and engine implementation suites belong in their leaf workflows. Keep `test:unit` and `npm --prefix packages/safe-bash test` for explicit broader development checks; do not run those suites or infrastructure self-tests during aggregate releases. Do not create changelogs, changesets, or generated release notes.


## safe-bash commands

When adding or implementing commands for `@poe-platform/safe-bash`:
- Every command must live in its own package at `packages/safe-bash-command-<command>`, with its own CI and GitHub Packages publishing workflow.
- Never bundle commands into grab-bag directories (such as `src/commands/muscle-memory`) inside `packages/safe-bash`.
- In `packages/safe-bash`, expose a thin adapter at `src/commands/<command>/index.ts` and pin the command's published version. Keep it out of the root workspaces; the main Safe Bash release bundles the installed package.
- Follow the standard command contract: export `create<Name>Command`, `create<Name>Commands`, `<name>Commands` plugin, `<Name>CommandsOptions`, and `<Name>Limits` with bounded resource accounting.
