# versions

Inspect and restore file history through a host-supplied backend. The command
does not create its own history store or access the host filesystem.

```ts
import { versionsCommands, type VersionsBackend } from "@poe-platform/safe-bash/commands/versions";

// Supply your storage implementation of VersionsBackend.
shell.use(versionsCommands({ backend }));
await shell.exec("versions log -l 10 -v /notes");
await shell.exec("versions diff -c 7 /notes/draft.txt");
await shell.exec("versions restore -r 2 /notes/draft.txt");
```

| Command | Result |
| --- | --- |
| `versions log [-l N] [-v] [path]` | Newest revisions first; defaults to the current directory. `-v` includes changed paths. Directory history includes descendants. |
| `versions cat -r N path` | Exact historical bytes, including binary files. |
| `versions info path` | Path, node kind, latest revision, date and optional size. |
| `versions diff -r N path` | Unified diff from revision N to current content. |
| `versions diff -r N:M path` | Unified diff between two historical revisions. |
| `versions diff -c N path` | Changes from the preceding revision of this file to N; revision numbers may have gaps. The first revision compares against an empty file. |
| `versions restore -r N path` | Restore a file as a new revision, rejecting concurrent changes. |

Revision numbers are exact IDs from that file's log, including any gaps; they do
not select the nearest older revision. Revision numbers and limits are positive
safe integers. `--` ends option parsing.
Diff exits successfully whether contents are equal or different, and reports
binary differences without decoding the data. Errors exit with status 1;
cancellation preserves the supplied abort reason.

The backend receives absolute paths and the command context. It owns authorization,
historical reads and persistence. `info.currentVersion` must identify both the file
and its current content generation. `restore` must compare that token and replace
the content of an existing file atomically, rejecting updates, missing files and
delete/recreate races. It must not
emulate this with an independent read followed by a write. History iterators must
honor cancellation and are closed when the requested limit is reached.

Default bounds are 1,000 log entries/changed paths per revision, 16 MiB total input,
16 MiB output, 100,000 diff lines, 100,000,000 diff work units and 16,000,000 diff matrix
cells. Override them through `limits`. Backend reads and restores receive their byte
bound before loading content; log receives its entry and output bounds. Diffs reuse
the bounded Safe Bash diff implementation with temporary in-memory files. The plugin
is opt-in; without a backend, history operations report that history is unavailable.
