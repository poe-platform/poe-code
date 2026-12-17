# tar

Carry a directory’s files together through an export or handoff. `tar` creates an archive from virtual files and can list or restore its contents, letting a workflow move a collection without managing every entry separately.

Choose supported compression and metadata options for the receiving workflow; listing the archive lets you inspect what it contains before extraction.

```mermaid
flowchart LR
    Need["Files belonging to one handoff"] --> Action["tar: bundle the directory entries"]
    Action --> Result["An archive to transfer or restore"]
```

| Task               | Command                         |
| ------------------ | ------------------------------- |
| Create an archive  | `tar -cf archive.tar notes.txt` |
| List its contents  | `tar -tf archive.tar`           |
| Extract an archive | `tar -xf archive.tar`           |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { tarCommands } from "@poe-platform/safe-bash/commands/tar";

shell.use(tarCommands());
const result = await shell.exec("tar -cf archive.tar notes.txt");
console.log(result.stdout);
```

## Behavior and limits

Choose `--format=pax` (the default), `ustar`, `gnu`, or `v7` when creating an archive. GNU format supports long paths and links; V7 and USTAR reject metadata that their headers cannot represent. Reading supports old GNU sparse headers and PAX sparse versions 0.0, 0.1, and 1.0. Extraction streams holes as zero bytes and bounds the expanded file size.

USTAR names may contain UTF-8 within the header’s byte limits; default PAX output continues to use UTF-8 extension records for non-ASCII names. Reading accepts EOF after a complete member or one zero end block (with a warning for the latter); partial headers, bodies and padding still fail. Archive mutations require both end blocks. Names and metadata must be valid UTF-8: arbitrary legacy byte names are rejected rather than decoded into a different filesystem path.

Listing and member selection accept FIFO, device, and GNU incremental-directory entries. Selected FIFO/device extraction fails because the virtual filesystem cannot create those nodes. Incremental directories restore as directories without deleting existing children.

Append (`-r`), update (`-u`), delete (`--delete`), and concatenate (`-A`) support uncompressed archives with global PAX headers. Append and update also create an archive when it does not exist.

Hardlinks preserve shared file and symlink inodes. Extraction accepts safe existing targets and defers missing targets until their selected archive member appears, including chains of forward links. Missing targets and cycles fail; later members replacing a pending link take precedence. Targets must stay within the extraction root, without symlink ancestors, and linked symlinks must remain safe at their new location.

Select archive members with literal operands or `--wildcards` patterns, including POSIX bracket classes such as `[[:digit:]]`. Matching flags apply to subsequent operands and exclusions: `--anchored` / `--no-anchored`, `--ignore-case` / `--no-ignore-case`, and `--wildcards-match-slash` / `--no-wildcards-match-slash`. Exclusions use unanchored wildcards by default; member operands are anchored and literal.

Rename paths with `--transform='s/old/new/'`. Substitutions accept a match number, `g` for all remaining matches, and replacement case conversions (`\u`, `\l`, `\U`, `\L`, `\E`). Scope flags `r`, `s`, and `h` enable member names, symbolic-link targets, and hardlink targets; uppercase flags disable each scope. All three are enabled by default. For example, `--transform='s,^,bundle/,S'` prefixes member names and hardlink targets while preserving symbolic-link targets. Use `--show-transformed-names` to preview these names in a listing.

Creation and extraction require guarded atomic publication; unsupported host filesystem mutations fail with `ENOTSUP`. Built-in gzip, bzip2, xz and zstd codecs can be selected without launching a host process. Large jobs need suitable caller-backed scratch storage.

`-p` restores all permission bits, including setuid, setgid and sticky bits. `--same-owner` restores numeric IDs through guarded filesystem metadata updates; backends that cannot change ownership report an error. By default extraction keeps filesystem-assigned ownership. Owner names are retained in USTAR/PAX archives and verbose listings; `--numeric-owner` lists IDs instead. Creation accepts `--owner=NAME:ID`, `--group=NAME:ID` (or numeric IDs), and octal or symbolic `--mode`. Bare account names require account lookup, which is unavailable in the sandbox. PAX ACL and extended-attribute records are rejected explicitly because the filesystem contract cannot restore them.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
