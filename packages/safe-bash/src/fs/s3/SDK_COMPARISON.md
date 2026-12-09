# S3 inode identity

Compare retained resources with `compareFuseInodes` from SafeFS. Independent
remote clients can refer to the same backing object, so different transport
objects do not prove distinct storage. Preserve `undefined` when identity is
unknown, and propagate lookup, metadata, and cancellation failures.

Trusted hosts may register identity with `registerFuseIdentity(core, resolver)`.
The resolver validates the live inode and returns private stable domain/node
tokens for the resource used by content operations. Forwarding adapters must
preserve that binding; remapping or caching adapters cannot copy an unrelated
identity claim. Mark storage isolated only when it cannot alias another domain.

See the [shared identity guide](../../../../safe-fs/README.md#entry-points-and-shared-identity).
Identity comparison does not provide conditional publication or a revision lease.
