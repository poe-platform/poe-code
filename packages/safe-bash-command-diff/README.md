# diff

Compare files and directories in a virtual filesystem, with byte-preserving
output and explicit resource limits.

- Normal, unified, context, side-by-side, ed, forward-ed (`-f` / `--forward-ed`), RCS, conditional and custom output.
- GNU `--line-format`, `--old-line-format`, `--new-line-format`,
  `--unchanged-line-format` and `--{old,new,changed,unchanged}-group-format`
  select lines and groups with content, line-number, character and conditional substitutions.
  Extract added lines with `diff --unchanged-line-format= --old-line-format= --new-line-format=%L before after`.
- Tab expansion and side-by-side clipping account for wide and combining characters.
- Recursive directory comparison, exclusions and ignored-change options.
- Exit status 0 for equal inputs, 1 for differences and 2 for errors.
- Optional input, output, line, work, matrix, file, hunk and exclusion limits.
- Exact `--brief` comparisons of regular files use retained 64 KiB reads,
  including binary files and arbitrarily long lines.
- Normal, unified, context, RCS, conditional, custom, ed, forward-ed and side-by-side output uses
  bounded document, line-index and LCS caches backed by your filesystem, including
  stdin, streaming FIFO/character operands, whitespace/case normalization and
  display transformations.

```ts
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-platform/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash";
import { diffCommands } from "@poe-platform/safe-bash/commands/diff";

const fs = createMemoryFuseFileSystem();
await writeFuseFile(fs, "/before", new TextEncoder().encode("old\n"));
await writeFuseFile(fs, "/after", new TextEncoder().encode("new\n"));
const shell = new Shell({ fs }).use(diffCommands({
  maxInputBytes: 1_000_000,
  maxOutputBytes: 1_000_000,
  maxWork: 10_000_000,
}));
try {
  const result = await shell.exec("diff -u /before /after");
  console.log(result.stdout);
} finally {
  await shell.dispose();
}
```

`createDiffCommand()` returns one command; `createDiffCommands()` returns its
command family without registration. `diffCommands({ replace: true })` explicitly
replaces an existing registration. The default plugin rejects collisions.
Omitted quotas remain unbounded; set finite limits for untrusted inputs.

This internal workspace ships inside Safe Bash. Consumers use the public exports
above, without installing a separate diff package. It uses injected filesystem and
stream capabilities and does not invoke a host diff process. The bounded brief
path requires identity-checked retained reads from the injected filesystem.
When supported, exact revision guards also reject content changes during reads.
Backends that cannot compare exact revisions still check retained identity,
ancestry, size, and any revision changes they can detect. These reads do not
promise an immutable snapshot of concurrently edited files.
Indexed comparisons stage data and output in bounded page caches. Diff's storage
caches inherit `defaultStorageCacheBytes` from `safe-fs/storage`; integer tables
inherit that abstraction's entry-count default. These are per-cache limits, not
a command-wide memory cap. Output, LCS matrix, edit groups, normalization scratch
and paginated output each have an independent cache while alive, in addition to
the document engine's source and line-index caches. Larger inputs
spill through retained handles in your filesystem under `TMPDIR` (or the working
directory); use external storage for large workloads, since memory filesystems
retain spilled data in RAM. The backend must support positioned reads/writes,
exclusive creation, and conditional removal. Paginated output is staged in caller
storage and emitted in bounded blocks after formatting succeeds; its single-column
formatter also emits bounded chunks within long lines.
Blank-line filtering (`-B`) scans indexed lines in bounded blocks across output modes.
Ignored-line and function-heading patterns scan bounded blocks; backreferences
replay text and deduplicated search state through caller storage with one shared
page cache, plus the integer table's entry cache. Headings retain only their
displayed prefix. Directory entry grouping, matching and ordering use stored
records with one shared cache
plus individual entry names. Large listings acquire scratch handles before
restarting enumeration once, avoiding changes to a live directory snapshot.
Exclusion files, pattern descriptors and compiled byte globs share another
cache backed by caller storage. Shared stores divide one cache's byte budget;
they do not each retain a separate budget. Matching does not allocate regex state
against the input-byte quota; source bytes and exclusion quotas remain enforced.
Inspection receipts are released between operand pairs and exclusion sources;
only the current paths and their ancestors remain. Pending traversal and ancestry metadata, array-only directory backends and special-file
backends without streaming reads still have buffered paths; this is not a general bounded-memory guarantee for every diff option.
