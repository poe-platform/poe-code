# file

Choose a parser or conversion route from a file's contents, even when its name is missing or misleading. `file` recognizes supported signatures and returns a readable type or MIME value, giving an upload workflow a useful first inspection step.

Unknown contents stay unknown rather than being treated as a recognized format just because of their extension.

```mermaid
flowchart LR
    Input["An upload with an uncertain file type"] --> Action["Inspect supported content signatures"]
    Action --> Result["A type hint for selecting the next tool"]
```

| Task              | Use                           |
| ----------------- | ----------------------------- |
| Identify a file   | `file /input.bin`             |
| Print a MIME type | `file --mime-type /input.bin` |
| Omit the filename | `file -b /input.bin`          |
| Inspect a virtual device | `file -s /dev/null`      |
| Stream a filename list | `file -n -f -`          |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { fileCommands } from "@poe-platform/safe-bash/commands/file";

shell.use(fileCommands());
const result = await shell.exec("file /input.bin");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Identification uses supported content signatures, including Office ZIP documents, SVG, common images, FLAC, Ogg audio and Theora video, MPEG audio (including ID3-tagged MP3), MP4, ELF, Mach-O, Java classes, 7z, and RAR. An unknown type remains a generic result; the command does not unpack or execute the file. Human output includes PNG dimensions, depth and interlace, available ELF architecture and linking details, and text line terminators. Each `-f NAMEFILE` list is processed before the next option, using the options active at that point; ordinary operands run after all lists. Completed list results remain visible if a later option or list fails. Filename columns align within each operand or filename-list group. Control characters use octal byte escapes; terminal-dangerous Unicode characters remain escaped. Factories expose typed options and limits for bounded inspection.

Use `-n` or `--no-buffer` before `-f` to emit each completed filename-list entry immediately, awaiting output before reading the next entry. These lists use one space after the separator instead of aligning against later names. Ordinary operands retain their aligned columns and per-record writes. Input, argument, entry and work limits still apply across the whole command.

Use `-s` or `--special-files` to inspect virtual character-device bytes instead of reporting character-device metadata. Reported device sizes do not limit inspection; the same input, chunk, inspection, work, time and output limits apply as for regular files. Recognized prefixes stop reads early, and retained handles are released when inspection ends.

Symbolic links are identified without following them by default. Setting `POSIXLY_CORRECT` in the shell environment, even to an empty value, follows links instead. Use `-h` to inspect the link itself or `-L` to inspect its target; the last explicit flag wins.

Missing or unreadable file operands produce a diagnostic on stdout with exit status 0, and inspection continues with later operands. Input-list failures, stdin failures, and resource limits still fail the command.

PNG and PDF inspection stops after a conclusive prefix, reading at most 16 KiB from a file with default limits regardless of its size. Other formats continue reading as needed, including text and Office ZIP documents. Streams are closed when inspection ends. File reads are sized to the remaining input and filename-list byte allowances, as well as the chunk and inspection caps. An exhausted input or filename-list allowance permits only a separate one-byte EOF probe: empty means an exact fit, while any data fails the limit without being classified. Reaching the inspection cap stops immediately without probing for EOF.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
