# S3 filesystem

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
