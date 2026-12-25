# unzip

Get the files you need out of a ZIP delivery. `unzip` can list and validate entries before extracting selected contents, so a workflow can inspect a bundle and recover its inputs without a separate desktop archive tool.

Extraction places the files directly into the virtual workspace for subsequent commands.

```mermaid
flowchart LR
    Need["ZIP bundle received by the workflow"] --> Action["unzip: inspect and extract selected entries"]
    Action --> Result["Files ready in the virtual workspace"]
```

| Task                     | Command                          |
| ------------------------ | -------------------------------- |
| List entries             | `unzip -l archive.zip`           |
| Inspect ZIP metadata     | `unzip -Z archive.zip`           |
| Show compressed sizes    | `unzip -Zl archive.zip`          |
| Inspect detailed metadata | `unzip -Zv archive.zip`         |
| Show help or build information | `unzip -h` / `unzip -v`     |
| Extract an archive       | `unzip archive.zip`              |
| Read one entry to stdout | `unzip -p archive.zip notes.txt` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { unzipCommands } from "@poe-platform/safe-bash/commands/unzip";

shell.use(unzipCommands());
const result = await shell.exec("unzip -l archive.zip");
console.log(result.stdout);
```

## Behavior and limits

Reads STORE, DEFLATE, shrink, implode, Deflate64, BZIP2, and LZMA members, including archives that mix compression methods and WinZip AES wrappers. Listing, ZipInfo, and archive-comment inspection do not require a supported decoder or password. Zstandard (methods 20 and 93), PPMd, and other unlisted codecs can be inspected but cannot be extracted or tested. Gaps and unused local records are accepted, including Python wheel layouts; referenced entries still undergo overlap, integrity and resource checks. Duplicate optional extra fields and stale Unicode checksums fall back to the original metadata.

Quote archive filename patterns such as `unzip -q "deliveries/*.zip"` to process matching archives; directory components are literal. `UNZIP` (or `UNZIPOPT`) supplies default options. Override a default with a minus operator, for example `UNZIP=-qq unzip ---qt archive.zip` to restore test output.

ZipInfo (`-Z`) supports names-only (`-1`, `-2`), short (`-s`, the default), medium (`-m`), long (`-l`), and verbose (`-v`) reports. Verbose output includes archive comments, actual and expected end-of-directory offsets, disk information, central-directory size and offset, followed by retained entry metadata including compression, encryption, CRC, attributes, timestamps and comments. Use `-h` for archive headers, `-t` for totals, `-z` for archive comments, and `-T` for sortable timestamps. Member patterns, `-x` exclusions and `-C` case-insensitive matching apply to these reports; inspection does not extract files.

Use `-a` to convert entries marked as text to Unix line endings, `-aa` to convert every regular file, or `-b` to keep bytes unchanged. `-L` lowercases names from uppercase-only systems; `-LL` lowercases all names before matching and extraction. `-D` leaves directory timestamps at extraction time, while `-DD` also skips file timestamps. `-T` sets the archive timestamp to its newest member without extracting files.

`-B` saves overwritten files as `name~` (or numbered backups when that name exists); `-oB` replaces the unnumbered backup. Backups and replacement files publish together after payload verification. `-U` escapes Unicode filenames and `-UU` ignores Unicode path fields. `-X` restores recorded Unix user/group IDs when the supplied filesystem supports ownership changes; unsupported ownership changes fail explicitly. Privileged mode bits remain stripped.

Correcting ZIP offsets after prepended bytes emits a warning and returns status 1 while preserving recovered contents. Prefixed archives whose offsets are already correct remain successful. Invalid options return status 10, premature archive endings return 51, and unsupported compression or encryption returns 81. A member CRC failure returns 2 and processing continues with later members; extraction preserves an existing destination for the corrupt member. Resource and sandbox failures remain fatal.

Extraction uses the supplied filesystem and its publication capabilities. Configure archive, entry and byte limits when accepting untrusted archives; paths and output policies are enforced by the archive engine.

Unflagged FAT, HPFS and NTFS filenames use CP437; Unix/macOS names retain UTF-8 detection with a CP437 fallback. Explicit UTF-8 flags and Unicode path fields take precedence, independently of the host locale. Entry comments retain their original bytes, including when Unicode comment extra fields are present, matching Info-ZIP UnZip 6.0.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
