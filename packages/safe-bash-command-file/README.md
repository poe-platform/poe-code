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
| Report a PNG extension | `file -b --extension /blob.dat` |
| Print a MIME type | `file --mime-type /input.bin` |
| Print GIF creator/type | `file -b --apple /input.bin` |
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

Identification uses supported content signatures, including Office ZIP documents, SVG, common images including OpenEXR, XPM and Targa, binary Netpbm bitmaps/greymaps/pixmaps and PAM images, Sun/NeXT AU audio (`audio/basic` for PCM, mu-law and floating-point encodings), FLAC, Ogg audio and Theora video, MPEG audio (including ID3-tagged MP3), MP4, ELF, Mach-O, Java classes, 7z, and RAR. JPEG 2000 detection reports `image/jp2` for JP2 containers and `image/x-jp2-codestream` for raw codestreams, using only their headers; both stop inspection at a conclusive prefix. An unknown type remains a generic result; the command does not unpack or execute the file. Human output includes PNG dimensions, depth and interlace, available ELF architecture and linking details, and text line terminators. Each `-f NAMEFILE` list is processed before the next option, using the options active at that point; ordinary operands run after all lists. Completed list results remain visible if a later option or list fails. Filename columns align within each operand or filename-list group. Control characters use octal byte escapes; terminal-dangerous Unicode characters remain escaped unless `-r`/`--raw` is requested. `-N`/`--no-pad` removes filename column padding. Factories expose typed options and limits for bounded inspection.

Use `-n` or `--no-buffer` before `-f` to emit each completed filename-list entry immediately, awaiting output before reading the next entry. These lists use one space after the separator instead of aligning against later names. Ordinary operands retain their aligned columns and per-record writes. Input, argument, entry and work limits still apply across the whole command.

Use `-s` or `--special-files` to inspect virtual character-device bytes instead of reporting character-device metadata. Reported device sizes do not limit inspection; the same input, chunk, inspection, work, time and output limits apply as for regular files. Recognized prefixes stop reads early, and retained handles are released when inspection ends.

Symbolic links are identified without following them by default. Setting `POSIXLY_CORRECT` in the shell environment, even to an empty value, follows links instead. Use `-h` to inspect the link itself or `-L` to inspect its target; the last explicit flag wins.

Missing or unreadable file operands produce a diagnostic on stdout with exit status 0, and inspection continues with later operands. `-E`/`--error` instead reports an `ERROR:` result and exits with status 1. `-v`/`--version` prints the virtual classifier profile and exits immediately. Input-list failures, stdin failures, and resource limits still fail the command.

Use `--extension` to report `png` for detected PNG content, regardless of the filename. Other content currently reports `???`. This uses the same bounded inspection and output limits as MIME reporting.

Use `--apple` to print the Apple creator/type pair `8BIMGIFf` for recognized GIF content, regardless of its filename. Other classifications report `UNKNUNKN`. This uses the same bounded inspection as ordinary output.

Use `-k`/`--keep-going` for all matches supported by the bounded classifier, including structured content followed by text. Additional matches use `\012- ` separators, or literal newlines with `-r`. `-e TEST`/`--exclude TEST` skips a check; `--exclude-quiet` also accepts unknown check names. Checks include `soft`, `json`, `csv`, `text`/`ascii`, `encoding`, `tar`, `cdf`, and ELF metadata. Other upstream check names are accepted for stages this classifier does not perform.

`-P NAME=VALUE`/`--parameter NAME=VALUE` sets nonnegative integer inspection parameters: `bytes`, `encoding`, `regex`, `elf_phnum`, `elf_shnum`, and `elf_shsize`. `bytes` also caps filesystem reads and never raises a caller's `maxSniffBytes` limit. `elf_notes`, `indir`, and `name` are accepted but have no work to limit because this classifier does not inspect ELF notes or execute external magic rules. `-p`/`--preserve-date` uses the virtual filesystem's `noatime` handle capability; a filesystem without that capability fails before content is read.

DDS, FITS, Radiance HDR, PNG, PDF, binary Netpbm and Photoshop PSD/PSB inspection stops after a conclusive prefix, reading at most 16 KiB from a file with default limits regardless of its size. DDS recognition requires `DDS ` followed by little-endian 124, reports `Microsoft DirectDraw Surface (DDS)`, and retains `application/octet-stream`; a `.dds` suffix alone does not identify an image. Photoshop recognition uses the signature, version and positive width in the first 22 bytes; descriptions read dimensions, color mode and channel depth from the header without decoding pixels. FITS recognition requires the exact nine-byte `SIMPLE  =` prefix and reports `FITS image data` or `image/fits`, regardless of the filename. Radiance recognition requires the exact `#?RADIANCE` prefix followed by a newline, reports `image/vnd.radiance`, and never infers the format from a `.hdr` suffix. Farbfeld recognition reads its signature and available big-endian dimensions within the first 16 bytes, keeps `application/octet-stream`, and stops at the conclusive prefix without decoding pixels. Targa recognition uses the first 18 header bytes and reports `Targa image data` or `image/x-tga`, without requiring a footer or `.tga` suffix; its streams stop at the same conclusive prefix. PCM WAVE descriptions read bit depth, channel layout and sample rate from a leading `fmt ` chunk; descriptions stop at the 49-byte prefix and MIME output at 33 bytes. Short headers report only available fields. Other formats continue reading as needed, including text and Office ZIP documents. All-match mode and excluded soft magic disable this early stop so later checks see the bounded sample. Streams are closed when inspection ends. File reads are sized to the remaining input and filename-list byte allowances, as well as the chunk and inspection caps. An exhausted input or filename-list allowance permits only a separate one-byte EOF probe: empty means an exact fit, while any data fails the limit without being classified. Reaching the inspection cap stops immediately without probing for EOF.

QuickTime detection reads the `qt  ` major brand of an `ftyp` box and reports `ISO Media, Apple QuickTime movie` or `video/quicktime`, including extensionless files and fragmented stdin. HEIF image and sequence detection reads the `ftyp` major brand, including HEIC Main and Main 10 images. `--mime-type` distinguishes `image/heif`, `image/heif-sequence`, `image/heic`, and `image/heic-sequence`, even for extensionless files.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
