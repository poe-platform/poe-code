# stat

Find out what changed about a file without opening its contents. `stat` reports sizes, timestamps, permissions, and identities, helping scripts diagnose unexpected output or collect a metadata inventory.

Use a readable summary for investigation or a chosen output format when another command needs the values.

```mermaid
flowchart LR
    Need["File needing a metadata check"] --> Action["stat: inspect the virtual filesystem entry"]
    Action --> Result["Size, identity, and timestamps to compare"]
```

| Task                | Command                      |
| ------------------- | ---------------------------- |
| Inspect a file      | `stat report.txt`            |
| Print size and name | `stat -c '%s %n' report.txt` |
| Use BSD formatting  | `stat -f "%z %N" report.txt` |
| Inspect a filesystem | `stat -f report.txt` |
| Print filesystem counters | `stat -f -c '%b %f %a %c %d' report.txt` |
| Print terse filesystem metadata | `stat -ft report.txt` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { statCommands } from "@poe-platform/safe-bash/commands/stat";

shell.use(statCommands());
const result = await shell.exec("stat report.txt");
console.log(result.stdout);
```

## Behavior and limits

The default GNU report includes allocation blocks, I/O block size, device and inode numbers, links, permissions, owners, and timestamps; unavailable provider fields print `?`. Human timestamps use the shell’s `TZ` (UTC when unset), including IANA zones and POSIX offsets and daylight-saving rules. Custom `%N` formats honor `QUOTING_STYLE`: `literal`, `shell`, `shell-always`, `shell-escape`, `shell-escape-always` (the default), `c`, `c-maybe`, `escape`, `locale`, or `clocale`. Locale quoting follows `LC_ALL`, `LC_CTYPE`, then `LANG`; the default report keeps names literal.

GNU long options accept unique abbreviations (`--fo` for `--format`; `--f` is ambiguous). `--cached=MODE` and `--cached MODE` accept `default`, `always`, `never`, and their unique prefixes. `default` uses the filesystem provider’s normal metadata behavior. SafeFS does not expose metadata cache control, so `always` and `never` fail with `ENOTSUP` before accessing files; they do not silently promise cached or refreshed metadata. The last cache mode wins.

Metadata availability follows the filesystem provider. Unknown birth times print `0` with GNU `%W` (including terse output) and `-` with `%w`. GNU `%F` and BSD `%HT` distinguish regular files, directories, symbolic links, character devices, FIFOs, and sockets. A separate `-f FORMAT` with a path operand selects BSD formatting, including literal formats without `%`. A lone `-f PATH`, grouped `-ft`, or `-f` before another option retains GNU filesystem behavior. Use `--file-system` for an unambiguous GNU filesystem request with multiple paths. Likewise, `-t FORMAT` with a path operand selects a BSD time format; a lone `-t PATH` retains GNU terse output (`--terse` is unambiguous).

BSD formats accept `D`, `O`, `U`, `X`, `F`, and `S` output types, `H`, `M`, and `L` subfields, width, precision, and numeric flags. Use `%SHp/%SMp/%SLp` for permission groups, `%Sm` with `-t '%F %T'` for readable modification times, `%Hr/%Lr` for device components, and `%HT%SY` for file type and symlink target. `%n`, `%t`, `%@`, and `%%` insert a newline, tab, operand number, and percent sign. `-n` omits record-ending newlines; `-q` suppresses lookup errors while preserving failure status. `-r`, `-s`, and `-x` select raw, shell-variable, and verbose layouts. Dates use the supplied `TZ` (UTC by default) and locale environment.

Unavailable BSD metadata prints `?`, including file flags and inode generation, which SafeFS does not expose. Device numbers retain the sandbox's GNU/Linux encoding; device-name lookups are unsupported and never query the host. `%R` resolves within the sandbox. These formats do not grant access to host files or standard-input file descriptors.

GNU filesystem mode supports `%a` (available blocks), `%b` (total blocks), `%c` (total inodes), `%d` (free inodes), `%f` (free blocks), `%i` (hex filesystem ID), `%l` (filename limit), `%n` (operand), `%s` (transfer block size), `%S` (fundamental block size), `%t` (hex filesystem type), and `%T` (type name). Default and terse output include the filesystem counters. Unavailable fields print `?`; a missing operand or a failed statistics query still fails.

SafeFS file metadata does not expose filesystem capacity. Supply your sandbox's accounting through `statfs` in `createStatCommand`, `createStatCommands`, or `statCommands`:

```ts
shell.use(statCommands({
  statfs: (path, context) => sandboxStatistics(path, context.signal),
}));
```

The callback receives an existing, symlink-resolved absolute path in `context.fs`. Return `bavail`, `blocks`, `files`, `ffree`, `bfree`, `fsid`, `namelen`, `bsize`, `frsize`, `type`, and `typeName` as available. Numeric fields accept safe integers or bigints; block counts use `frsize` bytes. Omit unknown values. `%T` falls back to the file provider's `filesystemType`. The command does not inspect the host disk or invent capacity, and ordinary file/BSD mode never invokes this callback. Existing metadata argument, entry, and output limits apply.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
