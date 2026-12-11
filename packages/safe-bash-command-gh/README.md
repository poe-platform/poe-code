# safe-bash-command-gh

GitHub CLI (`gh`) command plugin for `@poe-platform/safe-bash`, written in pure portable TypeScript with VFS Git repository integration, full Pull Request lifecycle management, repository cloning/forking, REST & GraphQL API invocation, `jq` and Go-template output formatting, and injectable OpenSSH / OpenSSL providers.

## Feature Index

| Command Family | Subcommands | Key Capabilities |
| :--- | :--- | :--- |
| `gh pr` | `create`, `list`, `view`, `checkout`, `diff`, `merge`, `review`, `checks`, `comment`, `edit`, `close`, `reopen`, `ready`, `lock`, `unlock`, `status`, `update-branch`, `revert` | Full PR creation (`--fill`, `--fill-first`, `--fill-verbose`, `--draft`, `--template`, `--dry-run`), VFS Git checkout (`-b`, `--detach`), unified diffs (`--name-only`, `--patch`), merge/squash/rebase (`--auto`, `--delete-branch`, `--match-head-commit`), reviews (`--approve`, `--request-changes`, `--comment`), CI status checks (exit codes `0`/`1`/`8`), `--json` / `--jq` / `--template` |
| `gh repo` | `clone`, `create`, `fork`, `view`, `list`, `sync`, `set-default`, `edit`, `delete`, `archive`, `unarchive`, `rename`, `deploy-key`, `credits`, `gitignore`, `license` | Clones repositories into `safe-fs` with real `.git` history and automatic `origin` / `upstream` fork remotes; creates & forks repos with `--clone` or `--source --push` |
| `gh issue` | `create`, `list`, `view`, `edit`, `close`, `reopen`, `comment`, `delete`, `lock`, `unlock`, `pin`, `unpin`, `status`, `transfer`, `develop` | Issue lifecycle with URL repository resolution, assignee/project/milestone edits, body files/stdin, current-user comment editing/deletion (`--edit-last`, `--delete-last`, `--create-if-none`), linked branch creation (`gh issue develop --checkout`), cross-repo issue transfer |
| `gh project`, `gh ruleset`, `gh org`, `gh extension`, `gh codespace` | `create`, `list`, `view`, `edit`, `close`, `delete`, `field-*`, `item-*`, `check`, `install`, `stop` | GitHub Projects v2 management, repository rulesets, organization listings, extensions, and codespace state management |
| `gh api` | REST & `graphql` | `:owner`/`:repo`/`:branch` expansion, `-f` raw fields, `-F` typed/file/nested fields, `--input`, `--paginate`, `--slurp`, `--include`, `--jq`, `--template` |
| `gh auth` | `status`; offline simulation also supports `login`, `logout`, `token`, `switch`, `refresh`, `setup-git` | Injected HTTP owns authentication; credentials cannot be retrieved or changed through `gh`. Offline simulation supports multi-account & multi-host state in virtual `hosts.yml` and `GH_TOKEN`/`GITHUB_TOKEN`. |
| `gh release` | `create`, `list`, `view`, `edit`, `upload`, `download`, `delete`, `delete-asset`, `verify`, `verify-asset` | VFS asset upload/download with `--clobber` / `--skip-existing`, release edits with file/stdin notes, target and latest selection, `--generate-notes`, attestation verification |
| `gh run` & `gh workflow` | `list`, `view`, `watch`, `rerun`, `cancel`, `delete`, `download`, `run`, `enable`, `disable` | Workflow dispatch, job log inspection (`--log`, `--log-failed`), VFS artifact extraction |
| `gh gist`, `gh search`, `gh label` | `create`, `list`, `view`, `edit`, `clone`, `delete`, `rename`, `prs`, `issues`, `repos`, `commits`, `code` | Gist VFS cloning, multi-entity search qualifiers, label management |
| `gh config` | `get`, `set`, `list` / `ls`, `clear-cache` | Read settings from the virtual `config.yml` in `GH_CONFIG_DIR`, `$XDG_CONFIG_HOME/gh`, or `$HOME/.config/gh`, in that order. `set` writes global settings to that file. Host lookups read the virtual `hosts.yml`; an inline `hosts:` mapping in `config.yml` takes precedence. `set --host` writes to the virtual `hosts.yml` and updates the active user’s entry when one is selected. If both files contain host settings, writes preserve the accounts in `hosts.yml`. Custom keys can be set and read back; the list shows the standard settings. `clear-cache` removes the GitHub CLI cache from the virtual filesystem. |
| `gh secret`, `gh variable`, `gh cache`, `gh ssh-key`, `gh gpg-key`, `gh attestation`, `gh alias`, `gh status`, `gh browse` | Full management subcommands | Sealed-box secret encryption via injectable OpenSSL, SSH key fingerprinting via injectable OpenSSH, recursive alias expansion |

## Quick Start

```typescript
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGitCommand } from "safe-bash-command-git";
import { createGhCommand, createGitHubBackend } from "safe-bash-command-gh";

const fs = createMemoryFuseFileSystem();
const backend = createGitHubBackend({ defaultUser: "octocat" });
const gh = createGhCommand({
  backend,
  git: createGitCommand(),
});
```

All resource limits default to `Infinity` (disabled). Configure `limits` with positive safe integers to bound requests, HTTP/input/output bytes, files, items, or alias expansion depth (`maxAliasDepth`). Alias cycles are rejected even when depth is unlimited.

Default backend state (including tokens and aliases) is scoped to the filesystem and persists across commands, substitutions, pipelines, and shells sharing the same plugin and filesystem. Separate filesystem policy views keep separate backend state. Pass `backend` explicitly to share state across filesystems. Commands consume stdin only when an input option or subcommand requires it. Per invocation, `limits.maxInputBytes` caps aggregate stdin and file bytes, and `limits.maxFiles` caps distinct input file paths, including Git worktree reads.

## External authentication

With `http` configured, remote commands use the callback's GitHub responses. They never read or mutate the offline repository simulation. Use `-R OWNER/REPO`, `GH_REPO`, a repository URL, or a virtual Git remote; an empty filesystem does not imply an owner, repository, or branch. Enterprise repository hosts select their REST and GraphQL endpoints automatically. The callback API remains `GhHttpRequest → Promise<GhHttpResponse>` with byte bodies and the invocation's cancellation signal.

HTTP mode supports repository views/lists/settings; code, issue, PR, repository and commit search; PR/issue views/lists/comments and basic edits; PR creation with an explicit head branch, reviews, merges, diffs and checks (including `--required`); release metadata and basic edits; Actions run/workflow reads, job logs and lifecycle requests; and gist, label, secret-name, variable, cache, key, organization, ruleset and codespace reads and supported REST mutations. `--json`, `--jq`, and `--template` use GitHub data. Nested PR/issue fields use GraphQL to retain native `gh` IDs and field shapes. Lists follow pagination up to the requested item limit; REST and GraphQL API pagination share request/byte budgets and reject repeated pages. GraphQL errors fail even when HTTP returns 200.

Operations requiring unimplemented capabilities fail explicitly before execution: virtual Git cloning/checkout/fork synchronization, polling/watch, Projects management, extension execution, asset/archive transfer, secret encryption, attestation verification, aggregate status views, and unsupported mutation flags. Use `gh api` for additional REST or GraphQL operations. The full command table above remains available in offline mode; configuring HTTP never silently falls back to it.

Pass `createGhCommand({ http: trustedTransport })` to keep credentials outside the agent's shell. Supplying `http` makes authentication externally managed automatically. The command sends no simulated or environment `Authorization` header, ignores `defaultToken`, and rejects agent-supplied `Authorization`, `Proxy-Authorization`, `Cookie`, `Host`, and URL credentials. `gh auth status` reports external management, without claiming that a particular account has been verified. `gh auth token`, `status --show-token`, login/logout/refresh/switch, and Git credential setup/export fail without reading stdin or writing credentials. Aliases and synchronous evaluation cannot bypass this behavior. Without `http`, the existing offline simulation remains available.

```text
Agent shell → gh (no credential) → trusted HTTP closure (credential) → GitHub
Agent shell ← gh                ← sanitized response               ← GitHub
```

The trusted transport must keep its credential only in its closure: never put it in shell environment variables, the virtual filesystem, model input, `defaultToken`, or backend state. Those are not secret stores. The transport must:

- Allow only explicitly selected HTTPS GitHub hosts, validating every request, including pagination URLs. Reject URL credentials and unapproved hosts before attaching authentication.
- Disable automatic redirects or validate each redirect itself. Never forward credentials to another origin.
- Sanitize all response bodies and headers, including errors, redirect locations, cookies, and upstream echoes of the credential. Returned data is agent-readable through normal output, `--include`, JSON, jq, and templates. `gh` cannot redact a secret it never receives. Transport exceptions become a fixed error message, but the transport must also keep its own errors and logs free of secrets.
- Enforce the integration's allowed methods, endpoints, and GraphQL operations. Authentication isolation does not make the API read-only.

## Injectable / Faked OpenSSH & OpenSSL and Skipped Host Capabilities

- **Injectable & Faked OpenSSL (`options.openssl` / `GhOpenSslProvider`)**:
  - Provides pure-TypeScript `sha1`, `sha256`, `hmacSha256`, deterministic `randomBytes`, `generateRsaKeyPair`, `x509SelfSignedCert`, `encryptSecretForGitHub` (used by `gh secret set`), and `verifyAttestationSignature` (used by `gh attestation verify` and `gh release verify`). Any method can be overridden via `options.openssl`.
- **Injectable & Faked OpenSSH (`options.ssh` / `GhSshProvider`)**:
  - Provides deterministic `keygen` (`ed25519`, `rsa`, `ecdsa`), `fingerprint` (`SHA256:...`), `parsePublicKey`, `sign`, `verify`, and `connect` (used by `gh repo clone` over SSH and `gh ssh-key add`). Any method can be overridden via `options.ssh`.
- **Explicitly Skipped Host/Interactive Features**:
  - **Interactive Browser OAuth Device Flow & Native System Keychain (`keytar`/macOS Keychain/libsecret)**: Injected HTTP owns external authentication. Offline simulation uses `--with-token`, environment variables (`GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`), and VFS `~/.config/gh/hosts.yml`.
  - **Interactive Terminal Survey Prompts (`AlecAivazis/survey`) & External TUI Pagers**: All commands run non-interactively via CLI flags, stdin, `--fill`, and VFS templates.
  - **Codespaces SSH Daemon / Port Forwarding (`gh codespace`) & Native `gh extension` Binary Execution**: Excluded because virtual shell sandboxes do not spawn host OS daemons or download native platform binaries.
