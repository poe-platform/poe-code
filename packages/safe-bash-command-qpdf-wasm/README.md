# Qpdf Wasm for Safe Bash

Validate, repair, linearize, encrypt, decrypt, and reorganize PDF files with upstream QPDF.

| Command | Use |
| --- | --- |
| `qpdf` | PDF structure, page selection, encryption, and validation |

```ts
import { qpdfCommands, preloadQpdfWasm } from "@poe-platform/safe-bash-command-qpdf-wasm";

await preloadQpdfWasm();
shell.use(qpdfCommands({ replace: true }));
await shell.exec('qpdf /input.pdf --linearize /output.pdf');
const result = await shell.exec('qpdf --check /output.pdf');
console.log(result.stdout);
```

Register with an existing Safe Bash shell. `replace: true` replaces commands with
matching names; omit it when those names are not registered. Individual
`create<Name>Command` factories and `createQpdfCommands` are also exported.

The runtime is built from the official QPDF 12.4.3 source release with pinned
checksums. It runs on Node.js, Bun, browsers and Web Workers through the Safe Bash Wasm worker runtime.
No host executable or third-party Wasm distribution is required. Upstream and
library licenses are included in `dist/runtime/THIRD_PARTY_LICENSES.txt`.

Includes official zlib and Independent JPEG Group libraries and QPDF’s built-in crypto provider. Secure randomness uses Emscripten getentropy; it does not open a host random device. A source fix preserves popup and reply relationships when duplicating annotated pages. Passwords and all file operands follow upstream QPDF syntax.

Each invocation uses a disposable worker and the supplied SafeFS filesystem.
Binary stdin/stdout, exit statuses, and cancellation are preserved. `limits`
accepts `memoryBytes`, `maxInputBytes`, `maxOutputBytes`, `maxFileBytes`,
`maxOpenFiles`, `maxOperations`, and `timeoutMs`. Defaults include a 256 MiB Wasm
memory ceiling, 512 MiB I/O and file-write budgets, 64 open files, one million
filesystem operations, and a five-minute deadline. Wasm memory reservations
participate in the shell budget; worker JavaScript heap and compiled code need a
host process memory limit.

Preload trusted assets before sealing host filesystem access. Uses the same upstream build in Node, Bun, browsers and browser Web Workers.
Browser hosts must serve the runtime assets, enable cross-origin isolation
(`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`),
and permit `blob:` workers in their content security policy.
