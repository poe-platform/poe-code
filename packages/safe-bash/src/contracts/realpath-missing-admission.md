# Missing-path canonicalization admission

`realpath -m` resolves through the shared FUSE path helpers. The same
canonicalization applies to `--relative-to` and `--relative-base` values.
There is no backend-specific missing-target hook. Before missing-path resolution,
each operand receives a preliminary `statFusePath(..., { followFinal: false })`;
`ENOENT` and `ENOTDIR` permit continuation, `ELOOP` selects component traversal,
and other failures propagate.

In default physical mode (`-P`, without `-s`), paths containing `..` or a trailing
slash use the component traversal described below. Other paths then try
`realpathFusePath`, descending to a resolvable
prefix after `ENOENT` or `ENOTDIR` and checking final symlinks with
`statFusePath(..., { followFinal: false })`. Encountering a symlink or `ELOOP`
switches to component traversal of the original path. Reconstruction folds each
saved basename in reverse with individual `joinPath` operations; it does not
normalize the entire input before resolving links. Logical mode (`-L`) instead
normalizes the path before resolving links; `-s` returns the lexical result
without filesystem resolution.

For realpath mode, prefix traversal yields through `yieldTurn(signal)` every 32 missing
levels and every 32 reconstruction steps, with cancellation checks between
steps. CP does not gain these macrotask yields. Existing output before a later
failure/cancellation remains published. Errors that cannot select missing-prefix
or component traversal propagate without an extra yield.

This is cooperative scheduling, not arbitrary-host preemption or a universal
path-depth budget. Prefix traversal can still perform quadratic cumulative
prefix/string work. An injected filesystem call cannot be interrupted while it
owns the event loop; the shared FUSE path limits remain applicable.

The operation preserves current path behavior, including existing dangling-link,
file-ancestor, trailing-slash, and missing-prefix lexical-suffix behavior. It does
not establish full GNU canonicalize-missing compatibility. `realpath -e` does not
use missing-path reconstruction.

`readlink -m`/`--canonicalize-missing` uses a separate component traversal through
`statFusePath` and `readlinkFusePath`, preserving symlink and `..` order. Missing components,
non-directory ancestors and cyclic links are treated as directories; other
filesystem failures and cancellation propagate. This traversal yields every 32
steps and is also used by `realpath -m` for the cases described above.
