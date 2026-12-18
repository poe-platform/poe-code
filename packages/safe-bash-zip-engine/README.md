# ZIP archives on virtual storage

Inspect an archive or update its contents while keeping the work on your application's filesystem. This engine supplies ZIP record handling, metadata, retained reads, and staged publication for Safe Bash's archive commands.

Use it when implementing archive operations that need to reuse package structure and output handling. Callers can focus on which entries to read or change instead of each recreating the ZIP lifecycle.

```mermaid
flowchart LR
    A["ZIP archive and virtual files"]
    B["Validate and stage archive changes"]
    C["Atomically published archive"]
    A --> B --> C
```

- Shrink, implode, Deflate64, STORE, DEFLATE, BZIP2, and LZMA member decoding, including WinZip AES wrappers.
- Byte-preserving updates of opaque compression methods and strong-encrypted members, without decoding or decrypting them.
- Retained inode handles and bounded range reads for inputs.
- Anonymous backing files for working metadata.
- Destination revision receipts for publication.
- An explicit compatibility profile for Python wheel layouts.

## Use it

Register [zip](../safe-bash-command-zip/README.md) and [unzip](../safe-bash-command-unzip/README.md), then work with virtual paths:

```sh
zip bundle.zip report.txt
unzip -l bundle.zip
```

## Behavior and limits

Strict contiguous layout validation is the default. Internal readers can set `retain: true` to inspect or copy members whose codec, encryption, extraction version, or file attributes cannot be decoded. Retained members preserve their declared extraction version, flags, attributes, extra fields, and compressed bytes. Zstandard (methods 20 and 93), PPMd, and other unlisted codecs are supported only for metadata inspection and byte-preserving copying, not extraction or creation. Decoding still requires a supported format; encrypted directories and masked local headers remain unsupported. Internal readers can set `allowUnreferencedData: true` for wheel layouts with gaps or unused local records; overlap, integrity, and resource checks still apply. Unix ownership IDs survive reads and metadata rewrites. Absolute timestamps use extended Unix (UT), NTFS (millisecond precision), then legacy Unix fields, with DOS dates as the fallback. Unknown NTFS attributes remain intact. Duplicate optional extra fields use the first occurrence; Unicode fields with stale name or comment checksums are ignored. Duplicate ZIP64 or AES fields and truncated metadata remain errors. Working archives do not appear in source directories. Atomic publication requires filesystem support.

Unflagged FAT, HPFS and NTFS filenames use CP437. Unix/macOS filenames retain UTF-8 detection with a CP437 fallback. Explicit UTF-8 flags and Unicode path fields take precedence. Filename decoding is independent of the host locale. Callers can observe stale Unicode path checksums or select local names while retaining UTF-8 flags and producing writable archive entries.

See [SafeFS](../safe-fs/README.md) for storage backends.
