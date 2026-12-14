# NPM Publishing

Releases happen in GitHub Actions. Do not run `npm publish` locally. The only
exception is the first publish of a new package (see Initial Publish).

## Root Package

Prefer adding `Release: release.yml` after a blank line in the final commit
message of a series. Use `Release: release-safe.yml` for the scoped Safe
libraries or the matching workflow filename for another package. Ordinary
commits run CI without publishing. Manual workflow dispatch also works.

## Release Queues

On-demand package releases use GitHub's native concurrency queue independently
for each publisher:

```yaml
concurrency:
  queue: single
  group: release-package-name
  cancel-in-progress: false
```

Keep group names stable and unique to each publisher. Root validation and root
publication retain separate groups, so validation can continue while a previous
validated build publishes. Build-only validation has its own group. Each run
continues using its triggering commit and its own verified build artifacts.

The active run finishes even when `main` advances. Pushes without a release
trailer do not enqueue publication. While a release runs, newer dispatches replace
the pending run for that publisher. Independent concurrency groups keep unrelated publishers
parallel.
SafeFS and Safe Bash share a version and release queue. SafeJS publishes independently
through `release-safe-js.yml`, with its own version and queue. These workflows check
pull requests and automatically publish package changes pushed to `main`; shared
tooling changes run checks without publication. Manual dispatch uses the same queue.
SafeJS publication dispatches the trusted npm entrypoint, `release-safe.yml`, with
`package=safe-js`. That run only builds and publishes SafeJS; it uses a separate
concurrency group and has no SafeFS or Safe Bash job dependency.

Running validation and builds are never discarded merely because a newer commit
exists. Each run uses its triggering SHA, preserving the build and provenance
identity. The root and scoped Safe publishers retain their ancestry guards
against republishing changes already covered by a newer publication. The
`pin_revision` input is no longer needed: every active run keeps its revision.

GitHub schedules concurrency slots by arrival, which can differ from commit or
dispatch order. Pending manual dispatches use the publisher's queue and can
also be replaced; this queue does not promise a release for every requested SHA.
The manual-only opencode-poe-auth publisher retains `queue: max`.

Failed runs release their concurrency slot; inspect their errors and rerun them
when appropriate. New pushes never cancel active releases. GitHub's ordinary
workflow and job time limits still apply.

Pages publishing uses `queue: single` in the stable `pages` group with
`cancel-in-progress: false`. The active deployment finishes while newer pushes
replace obsolete pending builds, leaving only the latest pending deployment.
Pages publishes a current site snapshot rather than retaining every release.

Run `npm run lint:workflows` after editing a queue. Until actionlint supports
the new key, this route validates queue values and requires cancellation to be
disabled for `max`, then suppresses only actionlint's unsupported `queue` key
diagnostic. All other actionlint checks remain enabled.

See [GitHub's concurrency documentation](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)
and [actionlint's pending support](https://github.com/rhysd/actionlint/pull/654).

## Workspace Packages

### Scoped Safe Libraries

`@poe-platform/safe-fs` and `@poe-platform/safe-bash` use `release-safe.yml`.
`@poe-platform/safe-js` uses `release-safe-js.yml`. Each workflow checks and packs
its selected packages with published, pinned dependencies. SafeJS retains its
SafeFS pin, and Safe Bash retains its SafeJS pin. Safe Bash publication does not
require a new SafeJS release. The private workspace manifests are not publish
manifests; publish only the workflow's generated artifacts.

The combined consumer check installs the package's selected SafeJS version and
uses an npm override to share its selected SafeFS version across both packages.
This verifies shared filesystem identity across independently versioned runtimes;
the fresh-cache reinstall must preserve the same lockfile.

Safe Bash includes explicit command imports such as `/yes`, `/dd`, `/install`,
and `/yq`, plus `/devices` and shell-extension imports. These are shipped in the
same tarball and stay outside the default entry's runtime graph. There is no
separate optional npm package or package bootstrap. The default root package
also exposes these through `poe-code/safe-bash/<name>`. Existing command paths
remain unchanged. See `docs/safe-bash-command-imports.md` for usage and options.

The workflow verifies actual tarballs with Node and Bun, including a consumer
installed with optional dependencies omitted and a second consumer with exactly
`yaml@2.9.0`. YAML is an optional peer of Safe Bash and is loaded only when using
the explicit yq profile. The strict TypeScript fixture checks these public import
paths. A second independent tarball installation verifies distinct core identities.
Existing browser, historical-root coexistence and filesystem-only checks remain.
The optional `/playwright/cloudflare` adapter is staged from the private
safe-playwright-cloudflare workspace using its declared companion exports and
optional provider peers. Releases verify the installed adapter's generated
Worker/codegen assets, license notices, Worker host types, and native Chromium
conformance. Portable profiles ship through `/playwright`.

The next shared version is selected from the existing SafeFS and Safe Bash registry
versions. SafeJS selects its next version from its own registry history.
Registry failures stop version selection. After publishing, the workflow verifies
each exact version before reporting successful publication. Publishing happens
in GitHub Actions with the configured trusted publishers and provenance.

The verifier checks the matching SafeFS/Safe Bash release by default. Use
`--package safe-js` to verify an independent SafeJS release with its own exact
version and source commit; its installed filesystem check uses its published
SafeFS dependency. Neither check requires another release to share its version
or source. `--cloudflare` applies only to the SafeFS/Safe Bash release.

The verifier binds both the provenance workflow ref and dependency ref to the
exact dispatch ref, alongside the dispatch commit and archive digest. Its CLI
and programmatic `sourceRef` option default to `refs/heads/main`; frozen branch
or tag releases must explicitly supply their full ref.

A running release retains its original workflow and verifier even after a fix
lands on main. If an older run publishes successfully but rejects its frozen
ref during verification, use the corrected verifier from main against the
shared version selected by that same run, its original commit, and original ref:

```sh
node scripts/workflows/verify-safe-publication.mjs --cloudflare \
  --version <exact-version-from-existing-run> \
  --source <original-40-character-commit> \
  --source-ref refs/heads/<original-frozen-branch>
```

For an independent SafeJS release:

```sh
node scripts/workflows/verify-safe-publication.mjs --package safe-js \
  --version <exact-safe-js-version-from-existing-run> \
  --source <original-safe-js-40-character-commit>
```

To verify all three libraries in one installed consumer, add an independently
published SafeJS version and source to the matching SafeFS/Safe Bash check:

```sh
node scripts/workflows/verify-safe-publication.mjs \
  --version <exact-safe-fs-and-bash-version> \
  --source <safe-fs-and-bash-40-character-commit> \
  --with-safe-js <exact-safe-js-version>@<safe-js-40-character-commit>
```

Each archive is checked against its own version, source and integrity; the
`--source-ref` applies to all three. Ordinary npm and Bun resolution must produce
one canonical SafeFS runtime. Each installer starts with a separate empty consumer,
home and cache, using the same exact package versions. Generated files, manifest
changes and lifecycle state from npm cannot carry over into the Bun check.
Private command, contracts and `safe-bash-*-engine` packages must stay bundled;
the verifier rejects them as separate installed packages or public runtime requirements.
Linked manifests receive the same dependency and duplicate-runtime checks as regular
files. Installed links must resolve inside the consumer's `node_modules` tree.
Installed SafeFS root/core exports must omit the removed path-based filesystem
classes and helpers. Declaration checks also reject the legacy `FileSystem`,
`FileDescriptor` and `FileSystemCapabilities` types in SafeFS root/core/contracts
and the root SDK's filesystem exports when selected.
The combined check writes through SafeJS, reads
and removes through Safe Bash, and checks both libraries against the same SafeFS
instance in strict source and emitted-declaration consumers. A mismatched SafeJS
filesystem dependency fails verification; the verifier never overrides its pin.
The declaration consumer also requires invalid adapters, unbranded inodes, and
interchanged file/directory handles to fail type checking, so erased nominal types
or `any` cannot pass solely by accepting valid inputs.
When their cohorts are selected, invalid-adapter checks also cover the root SDK's
filesystem, Shell and SafeJS module, Toolcraft's filesystem, and TerminalPilot's
installer service through their emitted declarations.
Registry receipt and archive propagation are retried within the configured bounds.
After those checks pass, only npm's structured missing-release errors (`E404` and
`ETARGET`) start another installation attempt. Dependency conflicts, invalid
installed identities, runtime failures and type failures stop the check
immediately; a later successful attempt must not hide a consumer failure.
Failed consumers are cleaned before the verifier exits.

Add `--with-toolcraft <exact-version>@<40-character-commit>` to include the matching
`toolcraft`, `toolcraft-schema` and `toolcraft-openapi` release in the same consumer.
Their provenance must identify `release-toolcraft.yml` and their supplied source;
`--source-ref` applies to these packages too. This works with or without standalone
SafeJS. The check creates a command using the published schema and OpenAPI APIs,
runs it through Toolcraft's Safe Bash plugin, and verifies that its writes are
visible through the canonical SafeFS instance and ordinary shell commands.
Strict source and emitted-declaration consumers also pass the same filesystem
and plugin between Toolcraft and Safe Bash. Duplicate bundled SafeFS runtimes or
incompatible peer resolution fail verification.

Add `--with-terminal-pilot <exact-version>@<40-character-commit>` to include the
matching `terminal-pilot` and `terminal-pilot-mcp` release. Their provenance must
identify `release-terminal-pilot.yml`, the supplied source and `--source-ref`.
The verifier reuses TerminalPilot's installed FUSE fixture to compose its public
commands with Toolcraft, install and remove local/global skills, read them through
canonical SafeFS and check that the caller's filesystem stays usable. It also
composes the MCP group, then checks installer filesystem interchange with Safe
Bash and command composition through strict source and emitted declarations.
Fresh installs permit lifecycle scripts for TerminalPilot's native dependencies.
Node and Bun execute the fixture in each independently installed layout. Node
permits native addons for TerminalPilot; its JavaScript and compiler filesystem
access remains confined to the consumer. This option can be combined with
`--with-safe-js` and `--with-toolcraft` to check all these packages together.

Add `--with-poe-code <exact-version>@<40-character-commit>` to include the root
SDK, with provenance from `release.yml`. Its published peer requirements must
agree with the selected SafeFS and Safe Bash versions. The verifier reuses the
root installed FUSE fixture for configuration, shell and SafeJS access, retained
handles, directory cookies, streaming/cancellation, snapshots, conditional
publication/history, ordinary removal and separate trash. Strict source and
emitted-declaration consumers exchange the root filesystem with standalone Safe
Bash and pass the canonical filesystem to the root shell and SafeJS module.
Node and Bun run the fixture in both installed layouts, with Node filesystem
access confined to the consumer. Combine all four `--with-*` selections to check
the nine packages together; no dependency pins are overridden.

This repeats the archive, provenance, fresh-install, import and Cloudflare
artifact gates without publishing anything. Each package manager resolves its
lockfile and installs in one command with an empty cache: `npm install` and
`bun install` in separate empty consumers. Both installers use public npm without
credentials; consumers run only after each installation
succeeds. Both locks must match the verified package versions and archive
integrities. Downloaded provenance statements must match the archive, source
commit, ref and publishing workflow. This checks provenance consistency without
cryptographic signature verification. Bun installs the same verified archive
identities from its independently resolved lock. Every resolved transitive
dependency in either lock must come from public npm without embedded credentials; linked dependencies are
rejected. Private Safe Bash command, engine and contracts dependencies are rejected
even when installed under an alias; both manifests and locks identify the actual
package behind the alias. Bundled dependencies may omit a separate archive URL. Installed package
manifests are also checked for duplicate SafeFS runtimes and local-path runtime dependencies,
including bundled packages absent from npm's lockfile. Development dependencies
do not affect installed consumers. Both release checks require Node and Bun and
run the same imports and installed FUSE consumer in both runtimes for each
installation: inode lookup
and retained handles, rejection of foreign inode/file/directory tokens without
damaging either filesystem, directory cookies and rewind,
conditional atomic publication, independent snapshots/history, failed-stream
rollback, read/publication cancellation with error identity and stream cleanup,
and handle/path cleanup. Canceled reads must stop pulling bytes; canceled
publication must preserve committed contents and history without creating a backup.
If another writer creates the backup while replacement bytes are streaming, the
publication must reject with `EEXIST`, preserving the committed file, existing
history and the competing backup.
The fixture resolves only consumer-installed
packages, with Node filesystem permissions denying checkout access. Bun execution
disables automatic installation and dotenv loading. Each installed layout also
compiles a strict TypeScript producer using the canonical SafeFS instance with
Safe Bash or SafeJS, then checks a second consumer against its emitted declarations.
The pinned JavaScript compiler and Node types come from public npm; compiler
filesystem permissions deny checkout access and library checking stays enabled.
Each installer resolves its own dependency graph from the same manifest;
Bun cannot inherit npm's resolution. Package-manager temporary files stay inside
the attempt directory and are removed with the installed consumers.
Do not dispatch another release
or substitute the current branch tip or registry latest version. Keep consumer
publication work pending until these checks succeed; an older workflow run
remains failed even if this independent verification succeeds.

### Toolcraft Artifact Preparation

The root build rewrites workspace declaration imports for the `poe-code`
tarball layout. Those declarations are not the standalone package profile.
`toolcraft` and `toolcraft-openapi` therefore run their maintained, uncached
workspace build closures in `prepack`, before staging bundled dependencies.
Normal `npm pack` prepares portable declarations even after a root build;
do not bypass lifecycle scripts when creating these standalone artifacts.
Installation of the completed tarballs does not require build scripts.

Packing rebuilds the selected workspace and its declared build dependencies.
Run packaging checks serially: build and packing hooks mutate workspace
`dist` directories and temporarily stage bundled dependencies. Build output
goes to stderr so `npm pack --json` retains machine-readable stdout. The root
package retains its own `prepack` build and declaration-layout preparation.

The root smoke check installs the exact tarball once each with npm and Bun in
separate empty consumers using fresh caches and public npm, without credentials.
Each installation resolves its own lockfile and dependencies in the same command.
It emits declarations from its installed FUSE consumer, then
strictly compiles a second consumer against those emitted declarations. It
checks filesystem interchange with public SafeFS, Shell and SafeJS in both npm
and Bun installations, with compiler reads confined to the installed consumer.

Toolcraft's standalone and SDK checks and TerminalPilot's smoke check also use
one fresh install per consumer, without a separate lock-generation or reinstall
pass. Toolcraft checks its schema and OpenAPI archives, generated commands and
SDK declaration consumers. TerminalPilot also emits and consumes strict declarations
in both installations. It checks public SafeFS interchange with the installer services
and Toolcraft composition of exported commands, including the MCP group when
checking a TerminalPilot MCP tarball. Compiler reads stay inside the consumer.

The Toolcraft prepack build and recursive workspace packs retain the invoking
Node/npm executables instead of resolving npm again through lifecycle `PATH`.
The maintained Toolcraft smoke launchers use the same manager-selection helper
for packing, installation, and registry checks.
Direct invocation of the bundle helper without npm lifecycle metadata retains
its ordinary `PATH` fallback. The invoking npm still needs to support the
selected runtime; an installed-package runtime check alone does not validate
the package-building toolchain on that runtime.

Use `npm run smoke:toolcraft-sdk-types` for strict packed SDK declarations,
alongside `npm run smoke:toolcraft-standalone` and
`npm run smoke:toolcraft-entrypoints` for standalone runtime and bundle checks.
The standalone generator fixture uses `skipLibCheck: true`; it does not prove
that all dependency declarations typecheck strictly.

### Other Workspaces

Workspace packages use dedicated release workflows, for example
`release-toolcraft.yml`, `release-tokenfill.yml`, and `release-terminal-png.yml`.

Before making a workspace package public:

1. Remove `private: true` from the package manifest.
2. Keep `files: ["dist"]` so source-only files are not published accidentally.
3. Add repository metadata:

   ```json
   {
     "repository": {
       "type": "git",
       "url": "git+https://github.com/poe-platform/poe-code.git",
       "directory": "packages/<package-dir>"
     }
   }
   ```

4. Add or update a release workflow in `.github/workflows/`.
5. Run `npm run lint:packages`.

Release workflows should:

- expose `workflow_dispatch` for manual publication on `main`; `tiny-mcp-client` also publishes matching pushes to `main` after its checks pass, with both triggers sharing one release queue;
- build the package before publishing;
- publish with `npm publish --provenance --access public`;
- use GitHub OIDC provenance instead of npm tokens.

Required workflow permissions:

```yaml
permissions:
  contents: read
  id-token: write
```

Trusted publishing requires `npm >= 11.5.1` and `node >= 22.14.0`. In
`actions/setup-node`, set the Node version, then upgrade npm before publishing:

```sh
npm install --global npm@^11.5.1
npm publish --provenance --access public
```

## Initial Publish

The legacy procedure used a local first publish before configuring the
package's trusted publisher:

1. `npm login` (browser + 2FA).
2. From the package directory: `npm publish --access public`. Skip
   `--provenance` — it only works in CI. The 2FA prompt prints a
   `https://www.npmjs.com/auth/cli/...` URL to approve in the browser.
3. Verify with `npm view <package-name>` and a scratch `npm install`.
4. Configure trusted publishing for the package (see Trusted Publishing).
5. All later releases run from GitHub Actions with provenance.

### Automating steps 1–2 with terminal-pilot

Both prompts block on a browser approval, not a code typed back into the
terminal. Run them through the terminal-pilot MCP skill so the link opens
automatically and the assistant can wait for completion instead of relaying
a one-time code:

```
terminal_create_session  command="npm" args=["login"]
terminal_wait_for         pattern="https://www\.npmjs\.com/login"
open "<captured URL>"                          # plain `open`, not a specific browser
terminal_wait_for         pattern="Logged in"
terminal_close_session

terminal_create_session  command="npx" args=["-y","npm@11.5.1","publish","--access","public"] cwd=<package dir>
terminal_wait_for         pattern="https://www\.npmjs\.com/auth/cli"
open "<captured URL>"
terminal_wait_for         pattern="\+ <package-name>@"
terminal_close_session
```

Use `npx npm@11.5.1` for publish (not the locally installed npm) so the
prompt renders the browser-approval flow. Never pass `--otp=<code>` —
approving the link satisfies the OTP check without a code changing hands.

## Trusted Publishing

Configure trusted publishing on npmjs.com for each public package:

- Organization or user: `poe-platform`
- Repository: `poe-code`
- Workflow filename: the workflow that publishes the package
- Environment: leave empty unless the workflow uses one

After that, GitHub Actions can publish with provenance without `NPM_TOKEN` or
`NODE_AUTH_TOKEN`.

## Version Alignment

Package release workflows that publish independent workspace packages should
align with the current npm version before bumping:

```sh
set -eu
REMOTE=$(npm view <package-name> version)
npm version --no-git-tag-version --allow-same-version "$REMOTE"
npm version --no-git-tag-version patch
```

Use `--allow-same-version` so the first workflow run after setup does not fail
when the manifest already matches npm.
Do not convert registry failures into version zero. A genuinely absent new
package needs its separately approved bootstrap; an authentication or network
failure must stop version selection.

## Provenance Failures

If publish fails with an error like:

```text
E422 ... Error verifying sigstore provenance bundle ... package.json: "repository.url" is "", expected to match "https://github.com/poe-platform/poe-code" from provenance
```

Fix the package `repository` metadata. The URL must point to this repo, and
`repository.directory` must point to the workspace package directory.
