# process-runner-rust

Run host commands through the same Node streams and cancellation API, with
independent Rust execution policies and the existing own filesystem capability
contract. No third-party npm runtime package is required by the process adapter.

| Capability | Node API |
| --- | --- |
| Spawn commands, preserve stdout/stderr and return exit codes | `createHostRunner` |
| Cancel with AbortSignal or signal a child/process group | `RunHandle.kill` |
| Open host environments and select interactive shell defaults | `hostExecutionEnvFactory` |
| Replay deterministic runs and timed stream output | `createMockRunner`, `createMockRunnerByCommand` |
| Upload and download workspaces with rollback and conflict checks | `uploadWorkspace`, `downloadWorkspace` |

```typescript
import { createHostRunner } from '@poe-code/process-runner-rust';

const run = createHostRunner().exec({
  command: 'git', args: ['status', '--short'], stdout: 'pipe'
});
for await (const chunk of run.stdout!) process.stdout.write(chunk);
const { exitCode } = await run.result;
```

Stdin defaults to ignored input; stdout and stderr default to pipes. Explicit
environment maps replace the inherited environment. Detached runs and runs with
`killProcessGroup` signal the full process group on Unix and the child on Windows.
Already-aborted runs do not spawn or validate unused transport options. Process
errors and signal termination return exit code1; ordinary nonzero codes survive.
Result settlement and cancellation-listener removal happen once.

The own Node transport uses builtin child processes and retains stream, signal
and environment identities. Rust owns active-run stdio/group planning, result
admission, signal-target selection and lazy shell fallback order. The Rust core
uses std and the repository's own JSON and SHA cores; the single napi-rs addon is the only
native artifact.

Host environments do not transfer workspace files or detach/reattach. Their shell
uses own shell-spec overrides before configured/system defaults and never reads
unused fallback getters. An explicit shell environment remains separate from its
command fallback environment.

Mock runners replay a shallow copy of behaviors or look up live own command
entries. Consumed FIFO slots release their behavior references. Output completes
before the default result; explicit exit delays may finish earlier. Repeated kill
stops streams and settles once without rereading the exit-code getter.

This is an additive experimental process and workspace implementation.
Full malformed/getter fidelity, cross-platform artifacts remain in progress. Existing applications keep their
original TypeScript imports. Bounded cancellation measurements are not general
process performance or memory acceptance.

The portable core also provides a deterministic USTAR encoder for workspace
transfer. It borrows input payloads, checks UTF-8 path limits and preserves original
UTF-16 error text. The Node binding returns Node-owned archive buffers. For a
two-entry6.5KiB archive, a bounded comparison measured1.8–2.1µs native versus
9.3–10.2µs for the SDK encoder. Sampled RSS stayed82–84MB across131,072 further
encodes; the SDK stayed58MB.

Workspace uploads stage files and archives before promotion. Rust owns the
mutation and rollback order, ordered ignore rules, SHA-256 content state, size
admission, conflict checks and remote-deletion candidates. Node executes builtin
filesystem operations and keeps payload buffers outside retained native state.
Local and remote filesystems use the native FUSE interface from
`@poe-platform/safe-fs`, shared with the caller through a peer dependency.
Default filesystem sessions close after each transfer;
caller-supplied sessions stay open. Binary contents are preserved during upload
and download. Generated archives are ordinary `Uint8Array` values; Buffer views
are confined to the native hashing and archive boundary.
Downloads refuse or overwrite local conflicts, reject symlinks and use exclusive
temporary writes followed by rename. Download traversal and filesystem sequencing
currently remain in Node transport.

A bounded three-file upload/download comparison measured248–321µs per native
pair versus239–443µs SDK. Across4096 more pairs, native sampled heap grew
6.86→7.17MB and SDK6.98→7.40MB; both ended near120MB RSS and74KB live buffers.
The memory fixture releases only unreachable development memfs inodes at sample
checkpoints. Direct and packed16MiB workers pass;8MiB workers exhaust the heap
with the development filesystem loaded. These results establish neither a broad
performance gain nor lower total memory use.
