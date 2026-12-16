# patch

Turn a reviewed diff into the actual file changes. `patch` lets a workflow carry a small set of edits from review to application, instead of copying replacement files or retyping changes across a virtual workspace.

Apply unified, normal, context (old or new style), or ed patches. Reverse an earlier unified, normal, or context patch. Uniform indentation and RFC 934 encapsulation are removed before applying the diff, including nested encapsulation. Git diffs retain regular-file modes and support rename/copy headers, including changes without text hunks. The unchanged parts stay in place, and rejected changes remain visible for follow-up.

```mermaid
flowchart LR
    Need["Reviewed diff and existing files"] --> Action["patch: apply the selected edits"]
    Action --> Result["Updated files and changes needing attention"]
```

| Task                    | Command                       |
| ----------------------- | ----------------------------- |
| Apply a diff            | `patch -p1 < changes.diff`    |
| Apply an ed script      | `patch -e target < changes.ed` |
| Reverse an applied diff | `patch -R -p1 < changes.diff` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { patchCommands } from "@poe-platform/safe-bash/commands/patch";

shell.use(patchCommands());
const result = await shell.exec("patch -p1 < changes.diff");
console.log(result.stdout);
```

## Behavior and limits

`--help` displays supported options; `--version` and `-v` identify the virtual implementation. Unique long-option abbreviations are accepted (for example, `--str=1` for `--strip=1`); ambiguous abbreviations are rejected.

`patch` reads GNU defaults from the shell environment: `POSIXLY_CORRECT` enables POSIX target selection and backup behavior; `PATCH_VERSION_CONTROL` (or `VERSION_CONTROL` when unset) chooses backup numbering; `SIMPLE_BACKUP_SUFFIX` sets the simple backup suffix; and `QUOTING_STYLE` controls displayed filenames. Explicit command-line options override these defaults. Backup prefixes (`-B` and `-Y`) use the prefixed filename without a suffix unless `-z` supplies one.

Version-control acquisition from RCS, SCCS, Perforce, or ClearCase is intentionally outside the sandbox contract. Supply the files through the shell’s filesystem before applying a patch. `--get=0` and `-g0` are accepted for compatibility; other values fail with status 2 before reading patch input. `PATCH_GET` does not enable acquisition.

Ed patches support the line edits and literal-dot quoting emitted by `diff -e`; they never execute shell commands or open an external editor. Like GNU patch, ed input ignores `-R` because it contains no original text.

`Prereq:` checks for a whitespace-delimited version in the target before applying each file patch. A missing version aborts with status 2; `--force` warns and applies anyway. Safe Bash never prompts: reversed patches are skipped by default, `--batch` (`-t`) permits automatic reversal, and `--reverse` (`-R`) explicitly reverses a patch. `--forward` (`-N`) still skips already-applied patches in batch mode.

Mutation requires a filesystem that supports guarded atomic publication. Memory filesystems support this; native host filesystems reject unsupported conditional publication before changing files. Git rename/copy operations refuse an existing destination. Symlink paths (including symlink parent directories), hard-linked targets, and special-file modes are intentionally unsupported so patch publication cannot mutate aliased files. `--follow-symlinks` is rejected; selected linked targets fail with status 2 before publication. Patch content preserves arbitrary bytes; filename headers require valid UTF-8 without NUL.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
