# Git Rust

Give a virtual workspace repository history that scripts can inspect and change. This Git engine runs as a native CLI or as WebAssembly inside Safe Bash, covering the supported commands for commits, branches, diffs, and repository exchange.

The portable WASM artifact imports `git_host.check_budget(): number`. Return `1` to continue or `0` to stop. It checks every function and loop, including request parsing, codecs, history traversal, aliases, and response encoding. Bulk byte copies run through checked loops. On refusal, discard the instance and its private memory without calling further exports; create a fresh instance for the next invocation. Unconfigured hosts can return `1`.

`MemoryFs::with_filesystem` embeds the engine over a caller-owned `fs::FileSystem`; `execution::with_limits` supplies native cancellation and memory admission for that invocation. Safe Bash uses these interfaces to run local Git operations directly over its Fuse filesystem.

Use it when an agent needs to understand an earlier change or save a new one in the filesystem its host provides. The command and transport support below defines which workflows are available; it is not a promise of every Git behavior.

```mermaid
flowchart LR
    Need["Workspace files and repository history"] --> Work["Inspect changes, commit, or manage branches"]
    Work --> Result["Recorded revisions for the next task"]
```

## Feature Index Card

| Category                        | Supported Commands & Capabilities                                                                                                                                                                                                                                     |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Porcelain & History**         | `init`, `clone`, `add`, `mv`, `rm`, `restore`, `reset`, `status`, `commit`, `amend`, `log` (including `--since` / `--after` date cutoffs and `--since-as-filter` full-history filtering), `show`, `diff`, `blame`, `shortlog`, `describe`, `reflog`, `bisect`, `grep` |
| **Branching & History Rewrite** | `branch`, `checkout`, `switch`, `merge`, `rebase` (`--onto`, `--interactive`, `--autosquash`, `--rebase-merges`, `--root`, `--empty`, `--exec`, recovery), `rerere`, `cherry-pick`, `revert`, `stash`, `tag`, `worktree`, `submodule`, `notes`, `replace`                                                                                 |
| **Signing & Verification**      | `commit -S` / `--gpg-sign`, `tag -s` / `-u`, `verify-commit`, `verify-tag`, `log --show-signature`, `gpg.format = openpgp \| ssh`, `gpg.ssh.allowedSignersFile`, `gpg.openpgp.publicKeyFile`                                                                          |
| **Network & Wire Transport**    | `fetch`, `pull`, `push`, `remote`, `ls-remote`, `upload-pack`, `receive-pack`, `bundle`, `archive`, `format-patch`, `am`, `apply`                                                                                                                                     |
| **Hooks Lifecycle**             | `pre-commit`, `prepare-commit-msg`, `commit-msg`, `post-commit`, `post-rewrite`, `post-checkout`, `post-merge`, `pre-rebase`, `pre-push`, `pre-receive`, `update`, `post-receive`                                                                                     |

`worktree remove <path>` removes clean, unlocked linked worktrees and their registration. It refuses dirty or untracked contents, invalid ownership, main worktrees, and force flags.

`git fsck` validates loose-object hashes and structure, packs and indexes, references, staged objects, reflogs, and object connectivity. Shallow parents and submodule gitlinks retain their repository boundaries. `gc` and `repack` write complete packs and indexes; `gc` and `repack -d` then remove redundant loose objects and unkept old packs. They preserve unreachable objects and reflogs rather than expiring them. `unpack-objects` imports a validated binary pack from stdin. Unsupported maintenance options fail explicitly. Maintenance is bounded to one million objects and 256 MiB of decoded object content, with a 64 MiB per-object limit, in addition to the host's execution and memory budgets.

Rebase can reorder, edit, reword, drop, squash, and fix up commits through `.git/rebase-merge/git-rebase-todo`. Configure `sequence.editor` (or `GIT_SEQUENCE_EDITOR`) with a script in the virtual filesystem; use `:` to accept the generated todo, for example `git -c sequence.editor=: rebase -i --autosquash main`. Message edits use `core.editor` or `GIT_EDITOR`. `--rebase-merges` retains branch topology, including the `rebase-cousins` mode. Use `--continue`, `--skip`, `--abort`, `--quit`, or `--edit-todo` after a stop. `--empty=drop|keep|stop` controls commits made empty by replay; `--no-keep-empty` drops commits that started empty. Editors and `--exec` use bounded virtual hook commands, including `printf`, `cat`, and `git`; they do not launch host editors or arbitrary shell programs. Other rebase backends and strategy options remain unsupported.

Enable `rerere.enabled` to remember textual conflict resolutions across merges and rebases. Resolving a file and running `git rerere` (or committing it) records the result; the next matching conflict reuses it, including when surrounding context changes. Review and stage the result yourself, or enable `rerere.autoupdate`. `rerere status`, `remaining`, `diff`, `forget <path>`, and `clear` inspect or manage these records; clearing the current conflict preserves completed resolutions. Binary conflicts remain manual.

`git submodule init [<paths>...]` registers indexed submodule URLs from `.gitmodules` in local configuration, preserving customized URLs. Initialization does not fetch objects or create submodule checkouts.

`git init --initial-branch=topic` (or `-b topic`) selects the initial branch. `--bare`, `--quiet`, and `--object-format=sha1|sha256` are supported. SHA-1 remains the default. `rev-parse --show-object-format` reports the repository format; objects, trees, refs, indexes and packs use that format throughout. Reinitialization preserves the format and rejects an explicit change. Unknown options and unsupported formats fail before creating files. Run `git help init` or `git help blame` for built-in option help without a repository.

`git blame -p` / `--porcelain` emits commit metadata and original/final line numbers; `--line-porcelain` repeats metadata for each line. Use `-w` to ignore whitespace, `-M[score]` to trace moved blocks, and `-C[score]` to trace copies from files changed in the same commit. Repeat `-C` to search all files when the destination is created, or use it three times to search all files at every commit. The default alphanumeric score thresholds are 20 for moves and 40 for copies. Full IDs (`-l`), numeric `-L start,end`, revision selection, working-tree attribution, and exact renames are supported. Other blame options remain unsupported and return errors.

`git commit --only -- <paths>` (or `git commit -- <paths>`) refuses unchanged working-tree content and preserves the staged versions. Use `--allow-empty` to explicitly create an empty commit.

`git diff --check` validates added lines for trailing whitespace, spaces before tabs in indentation, leftover conflict markers, and new blank lines at EOF. Use `--cached` for staged changes and `-- <paths>` to limit validation; check errors exit with status 2.

`git hash-object -t blob|tree|commit|tag` hashes the requested object type from a file or `--stdin`; the default is `blob`. `-w` stores that same type. Structured payloads are validated before hashing or writing, with a 64 MiB object limit.

Rust servers can use `models::encode_pack` to encode a fallible iterator of
objects from their own storage, and `GitPktLine::decode` to parse a complete packet without
copying the trailing binary pack. It reports malformed or truncated framing as
an error. `GitPackIndex::from_pack` verifies pack and zlib checksums, object
counts, sizes and delta bases before returning an index; truncated packs never
produce partial success. `git verify-pack <pack>.idx` checks the matching pack
and every version-2 index field before reporting success; missing or corrupt
files fail. `--stat-only` is not supported. Decoding is bounded to 64 MiB per object, 256 MiB for
the encoded pack and aggregate decoded bytes, one million entries, and 64
nested delta reads. Invalid UTF-8 or duplicate tree names are rejected instead
of being silently changed. These codecs do not provide HTTP routing, storage
transactions, or authorization; an embedding server supplies those policies.

`git update-ref <ref> <new-oid> <old-oid>` and `git update-ref -d <ref> <old-oid>` compare the expected old value before changing loose or packed refs. A stale value leaves refs and logs unchanged. Use an all-zero old OID to create a ref only when it is missing. Symbolic refs update their targets, and competing updates are serialized by the filesystem storage lock.

`git rm --cached` refuses to discard staged content that differs from both HEAD and the working file, leaving all selected index entries unchanged. Use `--force` to override this protection; cached removal always preserves working files.

`git reset --keep` and `git reset --merge` check local changes before moving HEAD or replacing the index. Both preserve unrelated unstaged edits; `--keep` also refuses overlapping staged changes. A refused reset leaves repository and working files unchanged.

Checking out another commit, including with `switch -c` or `checkout -b`, preserves unrelated staged additions and their working files, as well as unstaged deletions of unchanged paths. Use `git add -u` to stage those deletions after switching branches. Branch deletion refuses the checked-out branch. Use `branch -d` for merged branches or `branch -D` to delete an unmerged branch.

The portable WebAssembly engine asks its host to admit every Rust heap allocation
before it occurs, including JSON, virtual files, packed objects and response
buffers. Retired buffers release their reservations. The `git_host` imports
`reserve_memory`, `release_memory` and `grow_memory` share the invocation's budget;
`git.memory` module metadata gives the initial linear-memory bytes to admit before
instantiation. Linear pages and instance-owned codec caches remain reserved until
the host discards the instance. A refused host allocation traps: discard that
instance and release its reservations without calling back into it. The default
remains uncapped; existing codec limits still apply.

## Using `git-rust` as Your Local `git` CLI

Build and install the native `git-rust` binary to `~/.local/bin`:

```bash
cargo build --release --manifest-path packages/git-rust/Cargo.toml --bin git-rust
cp packages/git-rust/target/release/git-rust ~/.local/bin/git-rust

# Optional: alias git to git-rust in your shell
alias git=git-rust
```

### Signing Commits & Tags with SSH Keys

```bash
ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519 -C "alice@example.com" -N ""
echo "alice@example.com $(cat ~/.ssh/id_ed25519.pub)" > ~/.ssh/allowed_signers

git-rust config gpg.format ssh
git-rust config user.signingkey ~/.ssh/id_ed25519
git-rust config gpg.ssh.allowedSignersFile ~/.ssh/allowed_signers

git-rust commit -S -m "feat: signed with Ed25519 SSH key"
git-rust verify-commit HEAD
git-rust log -1 --show-signature
```

### Signing and Verifying OpenPGP Signatures

Use an exported, unencrypted OpenPGP secret certificate as `user.signingkey`.
Encrypted secret keys return an error; an external GPG key ID does not import a
key from your host's GPG keyring. For external signatures, supply the signer's
exported certificate using `gpg.openpgp.publicKeyFile`:

```bash
git-rust config user.signingkey .git/signing-key.asc
git-rust config gpg.openpgp.publicKeyFile .git/signer-public.asc
git-rust commit -S -m "Signed commit"
git-rust verify-commit HEAD
```

The SDK exposes `pgp_sign_with_secret_key`, `pgp_public_key`, and
`pgp_verify_detached_with_key` through `git_rust::crypto`. Seed-based signatures
include a public certificate in a noncritical OpenPGP notation so verification
can run without a keyring. `pgp_public_key(seed, uid)` exports the certificate
for other OpenPGP implementations. A configured public certificate takes
precedence over the embedded certificate. Successful verification establishes
cryptographic validity and reports identity trust as unknown. Missing keys,
invalid signatures, and unsupported operations never report a good signature.

Signing requires a real secret certificate or SSH private key. Identity strings
and GPG key IDs never fabricate signing credentials.
