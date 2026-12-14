# Streaming checksums

Calculate digests and validate checksum manifests without loading complete files into memory.

```mermaid
flowchart LR
    Input["Byte stream"] --> Work["Streaming checksums"]
    Work --> Output["Encoded bytes or digest"]
```

## Use the commands

Register `byteCommands()` from `@poe-platform/safe-bash`, or select individual command plugins using their guides below. Then pass this syntax to `shell.exec()`:

```sh
sha256sum /work/report.txt
```

The checksum family also registers sha384sum, sha224sum, and cksum. MD5 and SHA-1 serve compatibility workflows and should not be selected for new collision-resistant security designs.

This directory composes command definitions for the byte family. The owning packages document public imports and command options:

- [sha512sum](../../../../../safe-bash-command-sha512sum/README.md)
- [sha256sum](../../../../../safe-bash-command-sha256sum/README.md)
- [sha1sum](../../../../../safe-bash-command-sha1sum/README.md)
- [md5sum](../../../../../safe-bash-command-md5sum/README.md)
