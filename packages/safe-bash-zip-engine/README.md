# ZIP archives on virtual storage

Read and update ZIP files through Safe Bash’s archive commands. The shared engine handles archive records, metadata, retained input access, and staged publication on the filesystem supplied by your application.

```mermaid
flowchart LR
    A["ZIP archive and virtual files"]
    B["Validate and stage archive changes"]
    C["Atomically published archive"]
    A --> B --> C
```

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

Strict contiguous layout validation is the default. Internal readers can set `allowUnreferencedData: true` for wheel layouts with gaps or unused local records; overlap, integrity, and resource checks still apply. Working archives do not appear in source directories. Atomic publication requires filesystem support.

See [SafeFS](../safe-fs/README.md) for storage backends.
