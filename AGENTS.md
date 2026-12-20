# Instructions

## Core Principles

NEVER EVER REVERT CHANGES THAT YOU DIDN'T MAKE

- TDD is a MUST (only for code changes, not for configs)
- Validate every reported issue against the current code before fixing it. Reproduce it with a failing test or other concrete evidence; if it cannot be validated, report that instead of changing code.
- SOLID
- YAGNI, KISS

When adding a new provider, the author should be creating 1 provider file, everything else is automatic, derived from the provider config. We can't have any if/case statements that will branch depending on the provider.

This is an internal repository. Work on `main`, commit completed changes without asking for confirmation, and push directly to `main` after the appropriate checks. Do not ask whether to commit or push. Create a branch only when explicitly requested. When the user asks to commit everything, include all pending source changes, not just files from the current task; omit generated build artifacts.

Monitor CI after pushing. When a release is requested by a commit trailer or manual workflow dispatch, also monitor publication.

## Bad habits that I want to avoid

- Functions that do nothing just proxy to another functions are not allowed
- Do not overuse constants, only for "business logic" not for things like concatenate two constants
- The tests should not be increasing complexity of the code.
- When you detect other changes, ignore them, never ask user what to do.

## Packages

Prefer adding code to specific packages e.g. `agent-spawn`. The core should be lightweight and only wire packages and expose public apis, sdk, cli, no real logic.

## github workflows

Do NOT write unit tests for github workflows
Use `npm run lint:workflows`

## Commits

- Follow Conventional Commits (`feat`, `fix`, `chore`, `docs`, `test`, `refactor`).
- Give every atomic improvement its own commit and push it directly to `main` (poe-code only); do not batch unrelated improvements.
- Commit all changes in the requested scope. A request to commit everything authorizes including other pending source changes without asking again.
- Do not add yourself as co-author!
- Do not commit files that are in gitignore
- We rebase not merge

## Delivery

- Report local commits, verified remote-main delivery, and successful releases separately. A local commit is not a completed push; a completed push is not a verified release.
- Close validated issues when their fixes are verified on remote `main`, without waiting for the release.
- Continue with the next validated issue while CI runs. When releasing, keep monitoring through successful publication.

## Release

Each package tests its own implementation. SafeFS publication runs `test:release`: public imports, retained native seek, memory snapshots, quota publication, and installed Node/Worker package checks. Its full `test:unit` suite stays in package CI and development checks; do not rerun it for each matching aggregate release. SafeJS publication runs `test:release` for public execution, cancellation and budgets, snapshot recovery, and module/capability ownership, plus portable package checks; generation, type checks, build/lint, and installed-runtime checks remain required. Its full `test:unit` suite stays in package CI and development checks. Safe Bash releases run `test:release`: small pipeline/redirection, plugin ownership, and filesystem runtime identity checks, followed by the installed-package checks below. Command and engine implementation suites belong in their leaf workflows. Keep `test:unit` and `npm --prefix packages/safe-bash test` for explicit broader development checks; do not run those suites or infrastructure self-tests during aggregate releases. Do not create changelogs, changesets, or generated release notes.

**Public npm packages must be independently installable.** Safe Bash, SafeFS, and SafeJS must include every internal runtime dependency they need (including XML); consumers must never need GitHub Packages, GitHub credentials, or an unpublished npm dependency. Preserve their public npm names and provenance publishers. Before publishing, install the exact tarball into separate empty npm and Bun consumers with fresh caches, no credentials, and external dependencies resolved only from registry.npmjs.org. Check their installed runtime and dependency closure. Name the npm tarball dependency explicitly (`<name>@file:<path>`) to avoid an extra extraction for package-name discovery. Do not add a separate lock-generation and reinstall pass to this release gate; fresh installation already resolves the lock and installs its dependencies. Workspace tests, successful uploads, and metadata receipts alone do not establish installability. Verify the downloaded npm artifact after publication too. Inspect the actual tarball when changing packaging: keep runtime code, data, declarations and licenses; omit caches, test fixtures and build-only payload. Package the prepared runtime tree once.

Each independent package owns a workflow that checks pull requests and automatically builds, lints, tests, and publishes package changes pushed to `main`. Shared helpers may be reusable workflows; publication stays in the owning package's workflow. Shared GitHub publishing-workflow maintenance does not republish every leaf on `main`; owners pick it up on their next package change or manual release. Pull-request checks still cover shared-workflow changes. Changes only to Safe Bash's test directory, runner tests, scheduler for the full test suite, or duration data run normal CI without publishing a new package. SafeFS changes confined to `tests/` or `src/**/*.test.ts` also run package CI without publishing the matching SafeFS/Bash pair. SafeJS changes confined to `test/` or `src/**/*.test.ts` run its full package CI without publishing. Internal Safe Bash documentation under `docs/` and Markdown files under `src/` are not shipped and do not trigger npm publication. Changes only to the non-code lint ignore list also stay in root CI and do not publish npm packages. Workflow path filters select package runs; selected `main` runs publish without a second Git-diff publication filter. When a package change already triggers its publisher on push, omit the `Release:` trailer and manual dispatch; they create a second request for the same release. Use an explicit release request when the intended change is outside the publisher’s push paths. Automatic and manual releases share their owning release queue and reuse an already-published revision when resuming. Release queues should finish the active run and keep only the newest pending revision, avoiding releases of every intermediate push.

Packages already published on npm retain their existing names and npm publishers. SafeFS and Safe Bash release together at one matching version through the established trusted `release-safe.yml` entrypoint. It publishes SafeFS → Safe Bash. Their builds and installed-package checks may overlap: Bash uses the same-run checked SafeFS tarball while npm processes publication, and its packed manifest keeps the matching public npm pin. Require the exact public SafeFS receipt and tarball hash immediately before publishing Bash; all other consumer dependencies resolve from public npm. Both packages verify their anonymous receipts and downloaded hashes, including resumed versions. SafeJS has its own `release-safe-js.yml` workflow, version, and release queue; it keeps its explicitly pinned published SafeFS dependency. Safe Bash keeps an explicitly pinned published SafeJS version and does not wait for SafeJS builds or releases. All three retain npm provenance and an npm-only consumer check. New leaf packages use GitHub Packages. In this mixed-registry repository, pin new npm-only dependencies by their exact registry.npmjs.org tarball URL; keep previously qualified GitHub dependency versions unchanged.

Install exact published dependencies and check only the selected package with Turbo. Keep Safe Bash and its runtime closure out of poe-code's main build/test graph. Package-specific build helpers belong inside their package. Use `.nvmrc` for the common Node LTS and preserve Toolcraft's compatibility matrix.

`push curl → curl checks and publication → push Safe Bash's new curl pin → SafeFS and Safe Bash checks and matching npm releases`

Run `npm run update:safe-bash` to update Safe Bash’s command, engine, and runtime pins and each command package’s own internal dependencies to their latest published releases, including integration metadata and affected lockfiles. It preserves npm/GitHub registry ownership and leaves third-party dependencies, peer ranges, engine source manifests, and unrelated packages unchanged. Registry lookup failures or mismatched SafeFS/Safe Bash versions stop before manifest edits; SafeJS may have a different version. Review the diff and run Safe Bash’s checks before pushing; the updater does not publish.

Publish dependencies first, then update intended consumer pins, lockfiles, and admission metadata. Safe Bash bundles its selected published commands and engines with one Contracts runtime; its published SafeFS dependency remains external. Never silently follow a dependency's latest version. The coordinated Safe release chooses one next unused patch across SafeFS and Safe Bash unless a source version is higher; SafeJS and other packages choose their own next unused patch. The registry and workflow summary record it, so no follow-up source-version-only commit is needed. Excluded packages are not root workspace lockfile owners.

Package integration suites under `scripts/` and `tests/integration/` are declared in the owner's `poeCode.scriptTests` and run by its `posttest:unit` hook. Root tests exclude these suites; the owner's CI paths and Turbo inputs include them and their fixtures. Repository CI retains source and template paths used by its remaining native builds.

For an already-qualified tarball, `publish-qualified-github-package.yml` verifies SHA-512 and source commit before publishing unchanged bytes. Coordinate with the regular publisher to avoid duplicate releases. Other product release workflows still support `Release: <workflow.yml>` trailers and manual dispatch.

## Configure commands / Providers

Regexes are not allowed. When modifying existing files, you must parse them and deep merge them. If you run into unsupported file e.g. yaml, install parser library.

The Providers should have as little as possible boilerplate, keep them simple, declarative. They should not know anything about logging, dry run.

Providers must be declarative and minimal: you are not allowed to add repeated information that can be inferred from existing config.

A provider may define an optional `spawn(context, options)` conversation function — the imperative hook that actually runs the agent (e.g. `gemini-cli`). Prefer the declarative `agent-spawn` config; reach for `spawn` only when the declarative path can't express the run.

## Testing

### Isolated checkout dependencies

- For full-workspace stress audits and Git worktrees, use `npm run install:isolated -- --ignore-scripts` (omit `--ignore-scripts` when lifecycle hooks are required). This detaches a root `node_modules` symlink before running `npm ci`, leaving the shared target and checkout artifacts intact.
- For isolated package checks, read the owning workflow's installation steps first. In the disposable checkout, follow `prepare package → workflow-selected installer → shared-runtime normalization → focused checks`. For packages using [.github/workflows/package-github.yml](.github/workflows/package-github.yml), run `node scripts/isolated-package.mjs prepare <package>` and follow that workflow's applicable installation and runtime-normalization steps. The full-workspace `install:isolated` route does not replace these steps.
- Soffice's workflow uses `bun install --ignore-scripts --backend=copyfile`, followed by its `normalizeSharedRuntimes` step. Use that route from the start: npm can spin at full CPU repeatedly replacing the same SafeFS dependency. Changing npm versions, deleting the lockfile, or changing overrides did not resolve the observed loop.
- Never run an installer through a `node_modules` symlink to another checkout. Detach the symlink without removing its target and install dependencies independently in each checkout. npm lifecycle hooks run too late to prevent workspace link mutations.

### Manual pre-push checks

- Before pushing, manually run the lint and test commands appropriate to the changed scope.
- Be selective because the full checks take a long time: use the narrowest maintained package or workspace checks that cover a focused change.
- Run the full `npm test` and repository-wide lint routes when a change is broad, crosses workspace boundaries, affects shared infrastructure, or focused checks do not provide enough confidence.

### Maintained build and test routes

- Use `npm run build` for the normal workspace build and root suffix stages; use `npm run build:workspaces -- --workspace=<exact-name>` only for an explicitly selected workspace build closure.
- Use `npm test` for root and every declared workspace unit task, including required build dependencies and native npm pre/event/post scripts. Root-only `npm run test:unit` is not a normal pre-push or CI substitute.
- Use the shared machine cache by default and explicit `--no-cache` execution for fresh verification. Derive task membership/dependency closure from maintained declarations; do not replace them with fixed task counts or a root-plus-Bash shortcut. Native and external-state checks remain fresh unless their complete execution inputs are represented in the cache.
- In unit mode, keep caller-supplied `SAFE_BASH_TEST_RG`, `SAFEJS_LOCAL_ROOT`, `S3_HTTP_EXPORTS_REVISION` and `FULL_GATE_ROOT` scoped to the actual @poe-platform/safe-bash workspace unit task. Do not synthesize optional profiles or count unavailable cases as passes.
- Before unit-mode children run, clear repository-local hook variables using `git rev-parse --local-env-vars`; leave the parent environment and global/private Git configuration unchanged so fixture Git commands use their own working directories.

### Unit Testing - speed is crucial

Any tests that takes longer shouldn't exist. Either mock slow dependencies or rewrite/remove the test.

Reference-tool comparisons use compact recorded results; do not run native reference commands in tests or CI.

Run behavior matrices once per distinct renderer or implementation, with small success/failure checks for command aliases and SDK wrappers that share it.

### Unit Testing - file changes

- Tests must not create files - use `memfs` library to test changes in memory.
  - Exception is snapshots, snapshots should be created on disk
- Tests must not query LLM - use abstraction to mock this reliably across all files

### Unit Testing - LLMs

Use docs/SNAPSHOT_TESTING.md

### Testing - test command

The whole point of the test command is to test spawn and not work around it.

Whenever making changes to agent definitions, use test command quickly verify

### safe-bash E2E Tests (Optional)

- `packages/safe-bash-e2e` is an optional, on-demand end-to-end and benchmark suite (`npm --workspace=safe-bash-e2e test` or `TSX_TSCONFIG_PATH=packages/safe-bash-e2e/tsconfig.json node --import tsx --test <file>`).
- Do not wire `safe-bash-e2e` into `test:unit`, `npm test`, or release/CI pipelines; run it only ad-hoc when you feel it is useful.

### Spot testing

`npm run dev -- <command> <args>`

### QA

QA is not a script e.g. typescript script. It's a plan in markdowon format that is executed by agent. If you spot any QA that is script, switch it over to markdown doc describing steps to execute.

### Visual testing - use screenshots to see

You must test changes via screenshots

`npm run screenshot-poe-code -- <command>`

e.g.

`npm run screenshot-poe-code -- --help`

Make sure they are designed well, functional and work correctly.
Test every change using screenshots that might have impact on visual cli
Don't write any screenshot tests, screenshots are only for adhoc validations

Do not use libraries like @clack/prompts or chalk directly, otherwise we won't achieve coherent style.

## Root README

Keep the main README up to date, changing in API or different behaviors
Do not add new sections, new additions unless specifically requested. 
Readme is our landing page, keep it simple

## Package README

- Package must have own readme. Approach it from user perspective, not contributor perspective (nothing about contributing in readme)
- Readme should be treated as marketing page for users, focus on solving their problems, use cases and code examples.
- It should typically include some index card of features e.g. commands available

## Planning

Planning docs MUST be in `docs/plans` folder, NO EXCEPTIONS even in planning. ABSOLUTELY NO OTHER PLANNING LOCATIONS!!!!!

Store temporary logs, run output, and generated evidence in `/out`, purge them after use, and keep `docs/plans` limited to actual planning documents.

WE ARE NOT USING CLAUDE PLANS

## CLI vs SDK

When implementing features e.g. new cli args, make sure to keep parity with SDK and expose the same args.

The CLI should be using SDK

## Interactive CLI

The goal is to have interactive CLI using the design_system
However, it is imperative that all configuration can be done also via cli args

Defaults are only accepted when --yes

Any action that theoretically takes longer than 700ms, shold use spinner, use your judgement, this is a soft guideline.

### Example <agent>

`$ poe-code configure`

- will prompt for agent and model, despite agent having a default

`$ poe-code configure --agent claude`

- will prompt only for model

`$ poe-code configure --agent claude --model Claude-Sonnet-4.5`

- will not prompt

### --yes option

Mainly for use in CI

`$ poe-code configure --yes`

- will accept the defaults

Automatically accept defaults

## Other recommendations

- When changing the visual language / design languge, make sure to run `npm run generate:design-docs`

## Figure it out

No failing test is a pre-existing issue, you need to make it work
Test timeouts must be fixed

## SKILLS

When editing poe-code skills, edit templates SKILL_


## Agent harnesses

When talking about agent harnesses, it's all of these

 - agent-harness - the SafeJS 
 - pipeline
 - gaslight
 - ralph
 - superintendent
 - ...


## safe-bash commands

When adding or implementing commands for `@poe-platform/safe-bash`:
- Every command must live in its own package at `packages/safe-bash-command-<command>`, with its own CI and GitHub Packages publishing workflow.
- Never bundle commands into grab-bag directories (such as `src/commands/muscle-memory`) inside `packages/safe-bash`.
- In `packages/safe-bash`, expose a thin adapter at `src/commands/<command>/index.ts` and pin the command's published version. Keep it out of the root workspaces; the main Safe Bash release bundles the installed package.
- Follow the standard command contract: export `create<Name>Command`, `create<Name>Commands`, `<name>Commands` plugin, `<Name>CommandsOptions`, and `<Name>Limits` with bounded resource accounting.
