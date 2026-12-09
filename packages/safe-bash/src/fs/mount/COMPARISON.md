# Mounted inode comparison

Use `compareFuseInodes(leftFs, leftIno, rightFs, rightIno, options)` from SafeFS
while both inode references are live. Mount views translate their qualified
tokens to backing authority; two routes to the same resource preserve identity.

The result is `true`, `false`, or `undefined` when proof is unavailable. Distinct
client objects, paths, or protocols do not prove disjoint storage. Readonly,
quota, overlay, and invocation views must preserve their own authority checks
before forwarding comparison. The result does not grant mutation authority or
protect a later operation from concurrent changes.

See the [native identity contract](../../../../safe-fs/src/contracts/filesystem.md)
and [trusted adapter registration](../../../../safe-fs/README.md#entry-points-and-shared-identity).
