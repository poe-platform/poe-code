# node

Use JavaScript when a shell workflow needs more involved data processing or document assembly. The virtual `node` command runs supported CommonJS and ES modules against the same files and pipes, so an agent can move from shell commands to a script without moving its inputs into a separate workspace.

Supply the libraries the task needs, then keep generated documents and script output in the existing workflow.

```mermaid
flowchart LR
    Input["A task needing JavaScript and workspace files"] --> Action["Run a script with the supplied libraries"]
    Action --> Result["Processed data or generated documents"]
```

| Task                   | Use                            |
| ---------------------- | ------------------------------ |
| Evaluate an expression | `node -e 'console.log(2 + 3)'` |
| Run an ES module       | `node /report.mjs`             |
| Run a script           | `node /script.js`              |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { nodeCommands } from "@poe-platform/safe-bash/commands/node";

shell.use(nodeCommands());
const result = await shell.exec("node -e 'console.log(2 + 3)'");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

The runtime uses QuickJS-NG with supported Node-style modules, not the host Node executable. `fs` accesses the shell filesystem, and child-process helpers invoke registered virtual commands. ES modules, CommonJS, async code, and streams use the supported compatibility surface. Timers support intervals, cancelable promise APIs, and handles with `ref()`, `unref()`, and timeout `refresh()`. The runtime drains referenced work before `beforeExit` and `exit`; `process.exit()` stops guest execution immediately. Exit codes accept integers and numeric strings, and the command status uses the low byte. An unsettled module await exits with status 13 unless the script sets an explicit exit code. Uncaught errors retain their type, message, and QuickJS stack frames. `child_process.spawn`, `exec`, and `execFile` run registered virtual commands asynchronously with piped streams, callbacks, `cwd`, `env`, shell selection, stdio routing, cancellation, timeouts, and callback output limits. Synchronous child helpers retain their existing input and encoding options. Child cancellation targets the virtual invocation; host processes, IPC, detached children, and operating-system process control remain unavailable. CommonJS resolves virtual files with `.js`/`.json` extensions, directory entry points, and ancestor `node_modules`; `require.resolve()` and `require.cache` share canonical virtual filenames. Package `main`, `exports`, `imports`, and `type` select entry points and module formats. ES module imports require exact relative filenames; use `import` to load `.mjs` files and packages with `"type": "module"`.

Native Rust and Rust/WASM Safe Bash run the same QuickJS engine, JavaScript modules, and module resolver directly. The native command is available without plugin registration and uses the shell’s virtual filesystem, command scheduler, cancellation, and resource budgets.

The CLI supports scripts, stdin, eval/print, syntax checks, preloads, and environment files. It does not provide an interactive REPL, `node --test`, inspector or V8 switches, or `--enable-source-maps`; unsupported options fail with status 9 before executing guest code. `node --version`, `process.version`, and `process.versions.node` report the fixed Node compatibility identity `v22.0.0` / `22.0.0`, not the QuickJS engine version or a guarantee of full Node.js 22 support.

`fs` supports rename, copy, append and write flags, recursive directory reads, BigInt metadata, and promise file handles for reading, writing, metadata and closing. POSIX `path` includes normalization, parse/format and basename suffix removal. File handles remain owned by the current invocation; filesystem budgets and cancellation still apply. Copy-on-write cloning with `COPYFILE_FICLONE_FORCE` is unsupported.

`performance.now()`, also available from `node:perf_hooks`, returns monotonic elapsed milliseconds for the current invocation. Other `perf_hooks` APIs are unavailable.

`Buffer` reads and writes signed and unsigned 64-bit BigInt integers in either byte order, including the `BigUint` aliases and shared subarray views. Values above the Number precision limit retain all 64 bits.

Console messages and `util.format` support Node-style placeholders and object inspection. `util.inspect` handles collections, circular references, and depth options. Deep assertions compare Maps and Sets; `assert.throws` and `assert.rejects` validate synchronous errors and rejected promises. `buffer.transcode(source, fromEncoding, toEncoding)` converts Buffer or Uint8Array views between ASCII, Latin-1, UTF-8, and UTF-16LE, including Node's encoding aliases and character substitution rules, within the invocation byte and operation limits.

`readline` and `node:readline` provide `createInterface({input, terminal: false})` for line-by-line stream processing through `line`/`close` events or async iteration. UTF-8 text, LF, CRLF, and final unterminated lines are supported; use `crlfDelay: Infinity` for CRLF split across delayed chunks. Interfaces support `pause()`, `resume()`, and `close()`. Terminal editing, prompts, and `readline/promises` are unavailable.

`v8.serialize(value)` and `v8.deserialize(buffer)` save and restore binary snapshots, including BigInt, Maps, Sets, circular references, sparse arrays, dates, regular expressions, errors, and byte views. They use Node's V8 wire format 15 with little-endian bytes, compatible with Node 22's default serializer. Serialized buffers can be stored in the virtual filesystem. Functions, symbols, weak collections, shared/resizable buffers, and other unsupported host values cannot be cloned. V8 engine controls and the low-level Serializer/Deserializer classes are unavailable. Serialization runs inside the guest's memory and execution budgets.

`Intl.DateTimeFormat` supports `format`, `formatToParts`, and `resolvedOptions` for grouping timestamps by local day or hour, including IANA timezones and daylight-saving transitions. Locale and timezone data come from the host runtime in JavaScript hosts and the bundled portable data in Rust and Rust/WASM. Construction and formatting count toward the operation budget. Other `Intl` APIs are unavailable.

Supply bundled libraries explicitly; scripts do not install dependencies. The separate [Node libraries](../safe-bash-node-libraries/README.md) package offers document, ZIP, and rendering libraries. Defaults allow 64 MiB guest memory, 16 MiB source, 1 MiB output, 4 MiB per-file bytes, and 1,000 accounted operations. Set `limits.inputBytes` to bound stdin separately from per-file access. Set `limits.timeoutMs` for a wall-clock deadline, including filesystem waits. Set `limits.cpuTimeMs` for cumulative active execution time: it pauses during trusted host calls, module loading, and host scheduling turns, then resumes with the remaining budget. Both time limits are disabled by default. Embedders processing a batch in one invocation can capture `resetLimits` through `onExecution(resetLimits)` and call it between items to renew time, operation, and stream allowances while preserving module state. Heap, loaded-source, and open-file bounds remain in force; renewal cannot clear cancellation or an exceeded limit. Pure guest CPU loops yield host turns at interrupt checkpoints about every 20 ms, allowing timer-driven caller cancellation without a configured time limit. Guest callbacks retain their normal ordering. Active time measures elapsed guest work, not OS CPU usage; synchronous host operations can still delay cancellation. These are runtime budgets, not a claim of complete process isolation; not every npm package or Node API is supported.

Crypto supports independent `Hash.copy()` branches for MD5, SHA-1, SHA-256, SHA-384, and SHA-512, plus AES ciphers, signatures, key generation, PBKDF2, scrypt, HKDF, and `crypto.webcrypto.subtle`. `crypto.timingSafeEqual` (also in `node:crypto`) compares ArrayBuffers and byte views, including their offsets and empty inputs. Unequal byte lengths raise `ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH`; invalid inputs raise `ERR_INVALID_ARG_TYPE`. Comparisons scan all equal-length bytes within the invocation byte, operation, and execution budgets. JavaScript execution does not provide a platform-independent constant-time security guarantee. Native Web Crypto keys stay scoped to one invocation; nonextractable keys remain nonextractable. RSA generation is limited to 4096 bits, and native password derivation is bounded by the operation budget. Encrypted key export is unsupported. Compression includes dictionaries, window sizes, strategies, and Brotli buffer, callback, and stream APIs. Brotli streams buffer up to the invocation byte limit before completing.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
