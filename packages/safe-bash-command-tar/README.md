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
| Save a verified sparse backup | `tar -cSWf backup.tar data/` |
| Save changes since the last backup | `tar -cg state.snar -f changes.tar data/` |
| Restore incremental changes and deletions | `tar -xGf changes.tar` |
| Keep newer files during restore | `tar -xf backup.tar --keep-newer-files` |
| Preserve replaced files | `tar -xf backup.tar --backup=numbered` |
| Split a backup into named volumes | `tar -cM -L 1024 -f vol1.tar -f vol2.tar data/` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { tarCommands } from "@poe-platform/safe-bash/commands/tar";

shell.use(tarCommands());
const result = await shell.exec("tar -cf archive.tar notes.txt");
console.log(result.stdout);
```

## Behavior and limits

Choose `--format=gnu` (the default), `pax`, `ustar`, or `v7` when creating an archive. Output records default to 20 × 512 bytes; use `-b1` for compact single-block records. GNU format supports long paths and links; V7 and USTAR reject metadata that their headers cannot represent. Reading supports old GNU sparse headers and PAX sparse versions 0.0, 0.1, and 1.0. Extraction streams holes as zero bytes and bounds the expanded file size.

USTAR names may contain UTF-8 within the header’s byte limits; PAX output continues to use UTF-8 extension records for non-ASCII names. Reading accepts EOF after a complete member or one zero end block (with a warning for the latter); partial headers, bodies and padding still fail. Archive mutations require both end blocks. Names and metadata must be valid UTF-8: arbitrary legacy byte names are rejected rather than decoded into a different filesystem path.

Listing and member selection accept FIFO, device, and GNU incremental-directory entries. Selected FIFO/device extraction fails because the virtual filesystem cannot create those nodes. Ordinary extraction restores incremental directories without deleting existing children. With `-G` or `-g`, directory records also remove children absent from the backup, within the extraction root and respecting exclusions.

Hardlinks preserve shared file and symlink inodes. Extraction accepts safe existing targets and defers missing targets until their selected archive member appears, including chains of forward links. Missing targets and cycles fail; later members replacing a pending link take precedence. Targets must stay within the extraction root, without symlink ancestors, and linked symlinks must remain safe at their new location.

Append (`-r`), update (`-u`), delete (`--delete`), and concatenate (`-A`) support uncompressed archives with global PAX headers. Append and update also create an archive when it does not exist.

Select archive members with literal operands or `--wildcards` patterns, including POSIX bracket classes such as `[[:digit:]]`. Matching flags apply to subsequent operands and exclusions: `--anchored` / `--no-anchored`, `--ignore-case` / `--no-ignore-case`, and `--wildcards-match-slash` / `--no-wildcards-match-slash`. Exclusions use unanchored wildcards by default; member operands are anchored and literal.

Rename paths with `--transform='s/old/new/'`. Substitutions accept a match number, `g` for all remaining matches, and replacement case conversions (`\u`, `\l`, `\U`, `\L`, `\E`). Scope flags `r`, `s`, and `h` enable member names, symbolic-link targets, and hardlink targets; uppercase flags disable each scope. All three are enabled by default. For example, `--transform='s,^,bundle/,S'` prefixes member names and hardlink targets while preserving symbolic-link targets. Use `--show-transformed-names` to preview these names in a listing.

`--newer-mtime=DATE` selects strictly newer modification times; `--newer=DATE` also considers change times. Both still traverse older directories. `--one-file-system` includes mount-point directories but does not descend across device identities; explicitly named mount points are traversed. Backends without device identity report an error.

`--sparse` writes GNU or PAX sparse maps while charging limits against expanded file sizes. `--verify` reads a named, uncompressed output back and compares its contents and metadata with the sources. Backup policies use guarded atomic publication, including archive replacement and append. `--keep-newer-files` retains regular files with equal or later mtimes. Replacing directories with backups is unsupported.

Listed incremental backups read and write GNU version 2 snapshots, advancing the snapshot only after successful archive creation and verification. `--level=0` starts over. Incremental creation uses GNU format; restore requires explicit `-G` or `-g` to apply deletions. Directory rename records and member-name rewriting are rejected rather than applied ambiguously.

Multivolume creation uses GNU format, `--tape-length` and repeated `-f` names. Supply the same names in order for reading. Volumes publish individually; failures leave completed volumes but never advance an incremental snapshot. Interactive media changes, compression, sparse members, and backup renaming are unavailable in multivolume mode.

Creation and extraction require guarded atomic publication; unsupported host filesystem mutations fail with `ENOTSUP`. Built-in gzip, bzip2, xz, zstd, compress (`-Z`), lzip, LZMA and lzop codecs run without launching a host process. Select them explicitly, use `-a` to choose by output suffix, or let reading detect the stream header. `-I` accepts built-in codec names and supported tuning options, for example `-I "xz -0 -e"` or `-I "gzip --best --no-name"`; filenames, shell syntax and external programs are rejected. Lzop blocks are limited to 256 KiB; multipart, extra-header and filter extensions are unsupported. Large jobs need suitable caller-backed scratch storage.

`-p` restores all permission bits, including setuid, setgid and sticky bits. `--same-owner` restores numeric IDs through guarded filesystem metadata updates; backends that cannot change ownership report an error. By default extraction keeps filesystem-assigned ownership. Owner names are retained in USTAR/PAX archives and verbose listings; `--numeric-owner` lists IDs instead. Creation accepts `--owner=NAME:ID`, `--group=NAME:ID` (or numeric IDs), and octal or symbolic `--mode`. Bare account names require account lookup, which is unavailable in the sandbox. PAX ACL and extended-attribute records are rejected explicitly because the filesystem contract cannot restore them.

`TAR_OPTIONS` supplies quote- and backslash-grouped default options before command-line arguments, without shell expansion or host command execution. Verbose listings use archive owner/group names and the shell’s `TZ` (UTC when unset); `--utc` and `--numeric-owner` override those choices. Filename quoting supports `literal`, `escape` (default), `c`, `c-maybe`, `shell`, `shell-always`, `shell-escape`, `shell-escape-always`, `locale`, and `clocale`, using `LC_ALL`, `LC_CTYPE`, or `LANG` (UTF-8 when unset).

`--ignore-failed-read` warns about missing, inaccessible, or unreadable sources and continues. Failed opens omit the member; read errors after its header pad the remaining payload with zeros to keep subsequent members readable. Incremental snapshots do not advance after ignored read failures. Archive-output failures, cancellation, source identity changes, and resource limits remain fatal.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
