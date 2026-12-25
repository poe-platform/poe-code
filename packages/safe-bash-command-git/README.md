# git

Keep revision history alongside the files in an agent's virtual workspace. `git` lets a workflow record an edit, inspect its diff, and work with branches and commits without first copying that workspace into a host repository.

This is useful when users need a reviewable record of how a generated or edited project changed during a run.

```mermaid
flowchart LR
    Input["Files changed during an agent run"] --> Action["Inspect differences and record commits"]
    Action --> Result["A revision history the user can review"]
```

| Task                | Use                |
| ------------------- | ------------------ |
| Create a repository | `git init -b main` |
| Inspect changes     | `git status`       |
| Review a diff       | `git diff`         |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { gitCommands } from "@poe-platform/safe-bash/commands/git";

shell.use(gitCommands());
const result = await shell.exec("git init -b main");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Use `git init --initial-branch=topic` (or `-b topic`) to choose the initial branch. Initialization accepts `--bare`, `--quiet`, and `--object-format=sha1|sha256`. SHA-1 remains the default; `rev-parse --show-object-format` reports the stored format. SHA-256 repositories retain their object and ref IDs across invocations. Unknown options and unsupported formats fail before creating files. `git help init` and `git help blame` describe the available options.

`git blame --line-porcelain file` provides original/final line numbers and author/committer metadata for each line; `-p` emits compact porcelain output. Add `-w` to ignore whitespace, `-M[score]` to trace moved blocks, or `-C[score]` to trace copied blocks. Repeating `-C` broadens the search to unchanged source files. Full IDs, numeric line ranges, explicit revisions, working-tree changes, and exact renames are supported; other blame options return errors.

Use `git fsck` to check object hashes, packs, indexes and connectivity, including refs, staged objects and reflogs. `git gc` and `git repack` create complete packs and indexes; GC and `repack -d` remove redundant storage only after successful packing. Unreachable objects and reflogs are preserved. `git unpack-objects` imports a binary pack from stdin and rejects corrupt input. Unsupported maintenance options return errors. Checks respect shallow history, submodule boundaries, and the invocation's resource budgets; maintenance also limits decoded content to 256 MiB, individual objects to 64 MiB, and object count to one million.

The Rust/WASM engine operates on the supplied filesystem and supports Node and portable Worker profiles without starting a host Git process. External remote operations require the configured HTTP transport and credentials. Set repository identity before creating commits. SSH-signed tags (`git tag -s -u key -m message v1`, or `tag.gpgSign` with `user.signingkey`) load their key from the virtual filesystem; use `gpg.format=ssh`. Tag listing does not read signing keys.

SSH-shaped URLs (`git@host:path` and `ssh://host/path`) can resolve to repositories already present in the supplied virtual filesystem, including under `/remotes`, `/ssh`, and `/srv/git`. This is virtual repository exchange, not an external SSH connection. Virtual host-key and identity checks do not establish authentication with a real SSH server. When no virtual repository matches, supported SSH URLs can fall back to HTTPS through the host's configured HTTP transport. Native SSH transport belongs to the standalone `git-rust` CLI, not this WASM command.

Merge, stash, patch, archive, and other operations follow their supported virtual profiles. Unrelated histories require `--allow-unrelated-histories`; rejected multi-file `git apply` leaves the worktree unchanged. Patch application supports Git binary literals and deltas, copies, reverse application, and `--check`, `--index`, and `--cached`. Limits cover entries, bytes, depth, and HTTP requests/bytes. Rust allocations, initial WASM memory and linear-memory growth, snapshot encodings, HTTP replay history, and clean-diff buffers also use the owning invocation’s live-memory budget, releasing reservations on success, refusal, and cancellation. Live Rust buffers and retained linear pages are admitted separately; each invocation discards its engine and codec caches after use. The bridge checks the owning execution budget before work and throughout filesystem snapshots, encoding, HTTP replay, alias expansion, and publication, propagating its original failure reason. Alias chains preserve arguments and stdin, reject loops at the first repeated alias, and expand without recursive stack growth. The engine also checks the same owning budget inside every WASM function and loop, including request parsing, history traversal, codecs, and response encoding. Refusal stops immediately and discards the private engine instance before any response is published.

Use `git -c sequence.editor=: rebase -i --autosquash main` to fold fixup commits into their targets, or `--rebase-merges` to retain merge topology. Interactive todo editing uses scripts in the virtual filesystem through `sequence.editor` / `GIT_SEQUENCE_EDITOR`; message editing uses `core.editor` / `GIT_EDITOR`. The bounded hook interpreter supports commands such as `printf`, `cat`, and `git`, without starting a host editor. Root rebases, empty-commit policies, `--exec`, and continue/skip/abort/quit recovery are supported; other backends and strategy options are rejected.

Set `git config rerere.enabled true` to record textual conflict resolutions and reuse them on later merges or rebases. Reused resolutions leave the index unmerged for review unless `rerere.autoupdate` is enabled. Use `git rerere forget <path>` to replace a recorded resolution; `clear` discards pending records while retaining completed ones.

Hooks must be executable files in the virtual filesystem; non-executable hooks are ignored. Absolute and repository-relative `core.hooksPath` directories use that same supplied filesystem. Operations that can run hooks snapshot the complete virtual filesystem under the configured limits, so external hooks and their file dependencies remain available. Hook scripts run in the engine's limited shell evaluator. Their shebang does not launch another interpreter, so hooks requiring Python, Node, or a full shell are not supported.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
