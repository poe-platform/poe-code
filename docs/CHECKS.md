# Running repository checks

Use `npm test` for the root and every declared workspace unit task, including
required builds and npm lifecycle hooks. Use `npm run build` for the complete
workspace and root build. Use `npm run lint` for source linting, typechecking, and workflows.

Native arithmetic oracle cases that require Bash 4.4 report explicit skips on
older host Bash versions. Their paired product arithmetic checks always run.

Successful ordinary workspace builds and compatible workspace unit results use a
machine cache by default. Root tests, non-Vitest native tasks, lifecycle-dependent builds,
and workspaces with directory symlink inputs still execute. Compatible unit
cache misses execute in fresh subprocesses of at most 100 files, retaining
per-file isolation and validating exact completion before caching results.

The cache lives in `$XDG_CACHE_HOME/poe-code/checks-v1`, or
`~/.cache/poe-code/checks-v1` when XDG_CACHE_HOME is unset. Set
`POE_CHECK_CACHE_DIR` to choose another directory. Content, dependency closure,
commands, runtime, and relevant environment changes invalidate results. Checkout
paths in npm's local executable search entries do not prevent cache reuse.

To run fresh checks:

```sh
npm test -- --no-cache
npm run build:workspaces -- --no-cache
npm run lint:eslint -- --no-cache
```

`TURBO_FORCE=true` also forces fresh maintained workspace builds and unit checks.
The lint diagnostic cache only stores clean ordinary results; authenticated input
reads and boundary receipts run every time. Processor and type-aware checks run
fresh. Root TypeScript noEmit checks retain incremental state in `.turbo/types`.

`tsc` is the pinned native TypeScript 7 compiler. The `typescript` import uses
Microsoft's TypeScript 6 compatibility package for ESLint, AST transformations,
and configuration parsing; its separate executable is `tsc6`. It is not a
fallback for native builds. This follows Microsoft's [side-by-side installation
guidance](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/#running-side-by-side-with-typescript-60).
Safe Bash discovers its admitted inputs through the native filesystem API, then
checks and emits those bytes once with native `tsc`. Its declaration import
rewrites and guarded output publication run after emit. Lint remains separate
and does not repeat that typecheck.
Its explicit consumer check uses the current public declaration layout and
selected published dependencies, retaining their shared and nested versions.
The already-published `@poe-platform/package-lint@0.0.1` dependency retains its
own TypeScript 5 API dependency; updating its source does not change that
published artifact. Neither compatibility dependency selects the build compiler.

For a focused build closure:

```sh
npm run build:workspaces -- --workspace=@poe-code/frontmatter
npm run build:workspaces -- --affected=origin/main
npm test -- --affected=origin/main
```

Affected selection includes changed workspace owners and their declared
transitive consumers. Root or unowned changes select all workspaces. Dirty and
untracked nonignored files count as changes. Root tests remain included.

Source linting uses Oxlint by default for supported ordinary module TypeScript
and JavaScript rules. Select either engine explicitly with:

```sh
npm run lint:eslint -- --engine=oxlint --no-cache
npm run lint:eslint -- --engine=eslint --no-cache
```

Safe Bash uses this same runner for exactly its `src` and `scripts` directories:

```sh
npm --prefix packages/safe-bash run lint -- --no-cache
```

Positional directories are literal repository-relative paths. Selecting them avoids
repository-wide traversal and includes independently checked packages, while
retaining the root rule configuration and ignore boundaries. Typechecking remains
a separate required build/compiler check; native lint does not replace it.

The native backend runs on snapshots of authenticated bytes. Unsupported rules,
TypeScript scripts needing strict module octal checks, processors, and type-aware
checks retain ESLint.
Positive native findings are confirmed by ESLint for matching diagnostics;
uncertain native execution falls back to ESLint. Explicit `--engine=eslint` uses
ESLint for all sources without invoking Oxlint. Oxlint's development runtime
requirement is Node 20.19 or Node 22.12 and newer; unavailable native execution
falls back to ESLint and does not change the product runtime requirement.
