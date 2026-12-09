# Lossless native values

SafeFS exports byte paths, exact metadata and wire encoders through its root,
portable core, and contracts entries. Retention and authority use the shared
[`FuseFileSystem`](./fuse.ts), with independent inode and handle lifetimes as
specified in the [native filesystem contract](./filesystem.md).

`BytePath` owns Unix path bytes. It copies input and returned arrays, rejects
empty paths and NUL, and never grants namespace authority. Do not decode arbitrary
native names through replacement-character UTF-8 and use the result as a new
path. The shared runtime accepts `BytePath` directly; string helpers require a
lossless UTF-8 round trip.

`encodeBytePath` produces octets by reading the carrier's owned bytes, independent
of a replaced public accessor. `decodeBytePath` accepts only dense arrays of
integer octets. Native directory names remain byte arrays; display decoding is
separate from lookup authority.

`fileOffset` admits nonnegative signed-64-bit offsets. Bigint values retain their
precision. A numeric input must already be a safe integer; converting an unsafe
number to bigint cannot recover lost bits. `encodeFileOffset` requires bigint
and emits a canonical decimal string. `decodeFileOffset` rejects leading zeros,
signs, fractional/exponent notation, unsafe ranges and nonstrings.

`ExactFileStat` carries bigint size, allocation, link count, and nanosecond
timestamps. `FuseStat` extends it with revision receipts, selected-resource
admission and diagnostic device metadata. Unknown fields remain absent; zero
is not a substitute for unavailable allocation, link count or identity.

`ObjectMetadata` carries mode, owner and nanosecond timestamp updates.
`encodeObjectMetadata` and `decodeObjectMetadata` validate all fields. Modes are
bounded to 07777; uid/gid values are nonnegative integers no larger than
4294967294. Wire timestamps are canonical signed-64-bit decimal strings.
Unsupported fields reject rather than being silently dropped. Encoding uses
`encodeFileTimestamp`; in-memory bigint precision does not imply that arbitrary
values fit the wire profile.

The remote-execution protocol owns its authenticated job handle registry and
wire identifiers. IDs must remain scoped to session, epoch, job and rights;
correlation identity is not permission. Native inode and handle tokens never
cross that boundary. Its caller uses the same FUSE acquisition and retirement
rules without a separate pathname or retained-object filesystem API.

`ExactFileSeekHandle` describes the remote descriptor cursor operation used by
that protocol. Positioned native reads and writes do not imply a shared cursor;
a cursor belongs to its owning open description and is independent of inode
identity. Closing one independent open must not close another.
