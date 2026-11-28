# Git in your virtual filesystem

`git merge rates fees` includes every named branch in one merge. Use `--no-commit` to stage the combined tree or `--squash` to commit it with a single parent; conflicting multi-head merges leave HEAD, index, and working files unchanged.

Run Git against `@poe-code/safe-fs` in Safe Bash, including Cloudflare Workers without `nodejs_compat`. The command uses the Rust Git engine compiled to WebAssembly and never starts a host process. Merging histories without a common ancestor requires `git merge --allow-unrelated-histories`; the default refusal leaves HEAD, index, and worktree unchanged. `git stash push -u` includes and removes untracked files; `stash apply` and `stash pop` refuse untracked-file collisions and retain the stash on failure. Reverting a merge requires `git revert -m N COMMIT` (or `--mainline=N`), where N selects the parent to keep; missing or invalid parents are rejected without changing the repository, including with `--no-commit`.

```ts
import { gitCommands } from '@poe-platform/safe-bash/commands/git';

shell.use(gitCommands());
await shell.exec('git init -b main; git add .; git commit -m "Initial commit"');
```

`git archive --format=zip -o release.zip HEAD` writes a ZIP archive; `.zip` output names infer ZIP when no format is supplied, and explicit `--format=tar` overrides the extension. `git archive HEAD report` exports only the committed report; directory and wildcard selections are supported, and unmatched paths fail before archive bytes are written. `git clean -f -e invoice.txt` preserves the excluded file while removing other untracked files; `--exclude` and repeated exclusion patterns are also supported. `git apply` validates every file before changing the worktree, so a rejected multi-file patch leaves all files unchanged. `git apply --directory=regional update.patch` prefixes patch paths with `regional/`, leaving same-named files at the repository root untouched; `--directory regional` is also accepted.

| Commands | Purpose |
| --- | --- |
| `init`, `config`, `status`, `add`, `stage`, `rm`, `mv`, `clean`, `update-index` | Manage a repository, worktree, and stage files |
| `commit`, `log`, `shortlog`, `describe`, `diff`, `show`, `grep`, `blame`, `reset`, `restore`, `checkout` | Inspect and update history, index, and worktree |
| `branch`, `switch`, `tag`, `merge`, `rebase`, `cherry-pick`, `revert`, `stash`, `notes`, `reflog` | Manage branches, rebases, notes, reflogs, and stashes |
| `format-patch`, `apply`, `am`, `archive`, `submodule`, `worktree` | Generate/apply patches, export tar or ZIP archives, and manage submodules/worktrees |
| `rev-parse`, `rev-list`, `for-each-ref`, `cat-file`, `hash-object`, `ls-files`, `ls-tree`, `ls-remote`, `show-ref`, `symbolic-ref`, `update-ref`, `merge-base`, `merge-tree`, `merge-file`, `fmt-merge-msg`, `rerere`, `interpret-trailers`, `column`, `check-ignore`, `check-attr`, `check-ref-format`, `diff-tree`, `diff-index`, `diff-files`, `write-tree`, `read-tree`, `commit-tree`, `mktree`, `mktag`, `pack-refs`, `index-pack`, `unpack-objects`, `verify-pack`, `patch-id`, `mailinfo`, `help`, `show-index`, `checkout-index`, `verify-commit`, `verify-tag`, `fsck`, `gc`, `prune`, `repack`, `count-objects`, `bisect`, `bundle`, `cherry`, `range-diff`, `sparse-checkout`, `replace`, `stripspace`, `show-branch`, `whatchanged`, `request-pull`, `var`, `name-rev` | Inspect and maintain Git objects, refs, and repository state |
| `remote`, `clone`, `fetch`, `pull`, `push` | Exchange changes through explicitly supplied HTTP |

`createGitCommand()`, `createGitCommands()` and `gitCommands()` accept no arguments. Optional `limits` bound filesystem entries, file/path bytes, depth, HTTP requests and HTTP bytes. Every limit defaults to `Infinity` (disabled); set a positive safe integer to enable a budget. Clean index-to-worktree diffs with default filesystem limits verify tracked content against the index without loading object history or walking untracked directories. Other invocations import the filesystem as a snapshot; changed entries are published even when Git reports a conflict or other nonzero exit. A failed request parser or input/output budget check publishes no filesystem changes. Adapter publication failures may leave partial writes, as with ordinary filesystem operations; serialize commands that mutate the same repository.

`git apply --include=PATTERN` and `--exclude=PATTERN` select file paths before checking or changing them; the first matching pattern wins, and any include pattern excludes unmatched paths. Pipelines and redirects supply standard input to `mktree`, `mktag`, `stripspace`, `hash-object --stdin`, `apply`, and `commit -F -`. Other invocations leave stdin untouched, so `git add` inside a `while read` pipeline preserves the next lines. `git init -q` and `git commit -q` (or `--quiet`) suppress informational output. Binary stdin is preserved; `limits.maxBytes` also bounds stdin bytes.

The command environment supplies `GIT_DIR`, `GIT_WORK_TREE`, author and committer names, emails and dates, `GIT_SSH_COMMAND`, and `HOME`. Overrides are scoped to each invocation; HOME config and SSH files are read only from the virtual filesystem.

Network operations require an explicit `http(request)` callback returning `{status, headers, body}`. The callback receives URL, method, headers, byte body and cancellation signal. Hosts control authentication, redirects and network policy. No ambient credentials or network access are used.

Workers bundlers should enable the `workerd` condition and import `.wasm` files as modules. An already imported `WebAssembly.Module` can also be supplied as `wasmModule`. Workspace builds and tests regenerate the runtime. The build installs the Rust `wasm32-unknown-unknown` target for the stable rustup toolchain and builds with that same toolchain, regardless of other Cargo installations in `PATH`.
