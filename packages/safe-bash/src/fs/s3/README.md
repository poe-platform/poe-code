# S3 filesystem

Run file-oriented workflows over data in an S3 bucket without first copying the whole bucket into a local workspace. This adapter presents object storage through the filesystem interface used by shell commands and scripts.

The application supplies transport and credentials and chooses the namespace policy. Check the provider's supported guarantees before relying on operations that expect local-filesystem semantics.

```mermaid
flowchart LR
    Input["Virtual filesystem operations"] --> Work["SafeFS adapter"]
    Work --> Output["S3 bucket and transport"]
```

## Use with Safe Bash

```ts
import { createS3FuseFileSystem, type S3Transport } from "@poe-platform/safe-fs/core";

declare const transport: S3Transport;
const fs = createS3FuseFileSystem({ transport, bucket: "documents" });
// Pass fs to Shell and destroy it when finished.
```

## Behavior and ownership

`createS3FuseFileSystem({ transport, bucket, ... })` returns the native inode
filesystem consumed by Safe Bash. Inject the transport and credentials explicitly.
`createS3NamespaceFileSystem` supplies the separate manifest-backed namespace
when conditional namespace publication and revision history are required.

The [SafeFS guide](../../../../safe-fs/README.md#options) documents transport
capabilities, prefixes, readonly policy, resource limits, and removal behavior.
The [native contract](../../../../safe-fs/src/contracts/filesystem.md) describes
retained reads, private staged writes, cleanup, and capability admission.

Ordinary object storage does not provide atomic conditional namespace publication
merely because it accepts a conditional object PUT. Rename may copy then delete;
remote failure can leave partial effects. Use the selected resource's native
admission fields and handle profile, and preserve `ENOTSUP` when the requested
guarantee is unavailable. Ordinary removal does not create trash entries.

`MockS3Client` supports deterministic tests of adapter behavior. Those tests do
not establish guarantees for a deployed S3 service or custom forwarding transport.
