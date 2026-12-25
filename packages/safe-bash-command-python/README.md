# python

Use a short Python script when a shell pipeline becomes awkward. The default `python` plugin runs standard-library code against the same virtual files as the rest of the session, so an agent can parse JSON, inspect source syntax, or calculate a result without exporting its workspace.

CPython 3.12 and its standard library are bundled as WebAssembly. Node.js and Bun applications can offer these workflows without installing host Python or downloading a runtime.

```mermaid
flowchart LR
    Need["Virtual data needing a small program"] --> Action["Embedded Python: parse or calculate"]
    Action --> Result["Results available to the same shell session"]
```

| Task                       | Command                                |
| -------------------------- | -------------------------------------- |
| Evaluate Python            | `python3 -c "print(42)"`               |
| Run a script               | `python3 analysis.py`                  |
| Run sync or async unit tests | `python3 -m unittest test_analysis.py` |

## Use in Safe Bash

File operands refer to files already present in the shell’s filesystem:

```ts
import { pythonCommands } from "@poe-platform/safe-bash/commands/python";

shell.use(pythonCommands());
const result = await shell.exec("python3 -c 'print(42)'");
console.log(result.stdout);
```

## Behavior and limits

The default interpreter provides standard-library modules, ordinary virtual-file imports, and `unittest`, including `IsolatedAsyncioTestCase`. Its `asyncio` event loop supports computation, tasks, timers, cancellation, and notifications from guest threads. `threading.Thread` supports shared state, locks, events, thread-local storage, and joining, with at most 16 live child threads per invocation. Threads take turns inside the same WebAssembly instance; they do not run CPU work in parallel. It has no guest JavaScript bridge, host networking, subprocesses, native extension packages, or bundled third-party libraries. Socket operations, descriptor polling, and `concurrent.futures` thread executors remain unavailable.

Each invocation runs in a terminable worker with a 30-second active execution limit, a 256 MiB WebAssembly memory cap, a shared 1 MiB stdout/stderr limit, and a 32 MiB stdin limit. Stdin is read on demand, so scripts can produce output before their input ends. Trusted filesystem and stdin waits pause the active timer; output waits and guest sleeps remain charged. File writes and allocated growth each have a 32 MiB invocation budget. Files are accessed on demand rather than copying mounted repositories at startup. Mutations take effect as they execute and can survive cancellation.

## Bring another runtime

Use an explicitly configured executor for scripts that need other packages or runtime capabilities:

```ts
import { pythonExecutorCommands } from "@poe-platform/safe-bash/commands/python/executor";

shell.use(pythonExecutorCommands({ createExecutor }));
```

`createExecutor` is a trusted factory supplied by your application. Select this registration instead of the default plugin. JSPI, worker, and Docker profiles have distinct prerequisites; runtime assets, package provisioning, and host services stay application-controlled. Dispose owned execution environments to release retained resources.

For Pyodide 314.0.6 JSPI hosts, apply `preparePythonJspiSource` to the pinned `pyodide.asm.mjs` before bundling it. This lets native calls, callbacks, dependency searches, and constructors suspend for virtual filesystem I/O. The helper rejects other interpreter sources. `createPythonJspiAssets` accepts either precompiled native modules or hash-only entries that compile authenticated bytes on first use; use the latter only in hosts that support synchronous runtime Wasm compilation, such as Node and Bun.

The executor installs its resume bridge after `loadRuntime` returns; that callback must not invoke Python's `run_sync`. Circular native dependencies work within one load chain. Preload a circular dependency group before separate tasks load its different members concurrently; those concurrent cold loads can wait on each other.

To allow virtual `subprocess.Popen`, explicitly grant the `subprocess` capability to a JSPI executor:

```ts
import { createPythonSubprocessCapability } from "@poe-platform/safe-bash/commands/python/executor";

shell.use(pythonExecutorCommands({
  createExecutor,
  createCapabilities: context => ({
    subprocess: createPythonSubprocessCapability(context, { maxChildren: 4 }),
  }),
}));
```

Children use the parent's configured commands, filesystem, execution budget and bounded byte pipes. `Popen` supports concurrent children, `communicate`, `wait`, `poll`, text/binary pipes, `DEVNULL`, stderr merging, and timeout followed by kill and drain. `run` and `check_output` use the same implementation when this capability is granted. Timeouts leave a `Popen` child alive; `kill()` and `terminate()` report `-9` and `-15`. Invocation cleanup cancels and drains remaining children. The optional `maxInputBytes`, `maxOutputBytes` and `maxChildren` limits supplement the shell's budgets; `maxTransferBytes` defaults to 16384.

`subprocess.run(..., stdout=out, stderr=err)` also accepts writable guest files, preserving binary bytes, offsets and append mode while leaving your handles open. Output streams into the files, including partial output before a timeout or cancellation. You can share one file between both streams or use `stderr=subprocess.STDOUT`. This redirection also works with the `shell` capability; stdin file redirection remains unsupported.

Only registered virtual executables launch. Missing commands raise `FileNotFoundError`; filesystem executables, inherited OS descriptors, process groups, sessions, PTYs and OS process controls are unsupported. `pid` is an invocation-local handle. Direct pipe use follows ordinary blocking semantics; use `communicate()` to drain output while sending large input. Nothing enables this capability by default, and there is no OS fallback.

Configured executors accept `--help-env`, `--help-xoptions`, and `--help-all`. Use `-x` to skip a script’s first line, and `-X` for options supported by the selected CPython build, including `tracemalloc`. `PYTHONHOME` selects standard-library and site-package paths in the virtual filesystem, using `prefix` or `prefix:exec_prefix`; the interpreter’s bootstrap remains bundled. `-E` and `-I` ignore Python environment settings. Interactive terminals remain unavailable.

The companion [Python libraries](../safe-bash-python-libraries/README.md) package supplies selectable document-library bundles for a matching configured executor; it does not add libraries to the minimal default interpreter.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
