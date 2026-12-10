# Command filesystem requirements

Commands can declare `filesystemRequirements` as modes with an `id`,
`description`, required FUSE `operations`, optional `anyOf` operation groups,
and a `mutates` marker. Evaluate the installed definition against the actual
`FuseFileSystem` instance:

```ts
import { createStandardCommands, evaluateCommandSupport } from "@poe-platform/safe-bash";

const help = createStandardCommands().map(command => ({
  name: command.name,
  ...evaluateCommandSupport(command, filesystem),
}));
```

## Reporting

- Absent metadata reports `declared: false`, `status: "partial"`, and no modes.
- An explicit empty requirement array reports supported; it declares no
  filesystem work for the command itself.
- A missing required method makes a mode unsupported. For `anyOf`, one complete
  group of available methods is sufficient to avoid that structural refusal.
- Present methods report unknown support. Their presence cannot establish
  permission or support for a selected inode, mount, open flag, or attribute.
- A mode with no required operations is supported. The aggregate is supported
  when every declared mode is supported, unsupported when every mode is
  unsupported, and partial otherwise. Inspect the modes to describe a subset.

`missing` and `unknown` contain FUSE operation names. `mutates` describes the
mode; it does not bypass or independently enforce filesystem policy. There is
no global capability map or selected-path capability callback.

## Execution and coverage

`assertCommandRequirements(context, requirements, selectedIds)` checks
cancellation and rejects structurally unavailable modes with `ENOTSUP`. Unknown
support proceeds to the actual FUSE operation, which enforces access, readonly
policy, quotas, supported flags, and conditional mutation guarantees. Supplying
an unknown mode ID is a programming error.

Read each installed command's declaration. Pure output and stdin-only modes
may need no filesystem operations. File input acquires retained inode and
handle authority and reads incrementally. Metadata, directory enumeration,
symlink traversal, writes, and publication have distinct operations; a read
method does not imply seekability or conditional publication support.

Commands retain their own ordering and admission rules. Early termination,
quiet searches, and unvisited inputs need not access the filesystem. A
requirement check neither consumes data nor takes a snapshot, so concurrent
changes and backend errors can still occur after it succeeds. It does not
synthesize a missing operation or authorize an unchecked fallback.

For routed storage, inspect the resolved entry and directory metadata where a
specific guarantee is needed. For example, atomic publication requires the
selected backend's publication support and revision guards; a method forwarded
by a mount is insufficient proof. Wrappers retain their own authority and
policy rather than exposing a backing filesystem to bypass them.

## Portable search pack

The opt-in `portableSearchCommands()` pack declares modes for `grep`, `rg`, and
`sed`. Data files, pattern/program files, directory walking, ignore files,
output files, and in-place updates can require different operations. Admission
follows the command's actual execution path and preserves its input ordering,
short circuits, output preparation, and cleanup ownership.

In-place and backup operations still require the relevant provider guarantees.
Requirements do not make a group of writes transactional, and method presence
cannot certify that a selected destination supports an atomic update.

## Boundaries

Optional and custom command packs are not automatically annotated. Registering
metadata neither parses argv nor enforces modes. Custom commands select their
modes and call `assertCommandRequirements` before effects; the FUSE provider
remains responsible for the operation's actual policy and atomicity.

Shell redirection is independent of command requirements. `echo > file` needs
output operations even though `echo` needs none. Append, exclusive creation,
descriptor interactions, cancellation, and cleanup are enforced by the shared
FUSE runtime and shell output layer. Command help cannot certify those routes.
