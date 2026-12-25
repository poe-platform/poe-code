# 7-Zip Wasm for Safe Bash

Create, inspect and extract compressed archives with upstream 7-Zip running
inside a disposable WebAssembly worker. Archive paths and extracted files use
the shell's SafeFS filesystem.

| Commands | Use |
| --- | --- |
| `7zz`, `7z` | Create, update, list, test and extract archives |

```ts
import { sevenZipCommands, preloadSevenZipWasm } from '@poe-platform/safe-bash-command-7zip-wasm';

await preloadSevenZipWasm();
shell.use(sevenZipCommands());
await shell.exec('7zz a -mx=1 /backup.7z /documents');
await shell.exec('7zz t /backup.7z');
await shell.exec('7z x -y -o/restored /backup.7z');
```

This is a standalone plugin. Register it with an existing Safe Bash shell;
use `{ replace: true }` to replace an existing command with the same name.
`createSevenZipCommand()` returns `7zz`; `createSevenZipCommands()` returns
both aliases. `SevenZipCommandsOptions` and `SevenZipLimits` are exported.

The engine is the official [7-Zip 25.01 source](https://github.com/ip7z/7zip/tree/25.01),
compiled with Emscripten 4.0.13 using upstream's single-threaded full console
build, with portability patches for the Wasm memory query, secure host
entropy used by encrypted archives, and hard-link creation through SafeFS.
TAR and WIM extraction preserves shared file identity and link counts.
Source checksums are pinned. No host
executable is required. Choose a compression level and dictionary size that fit the configured memory budget;
for example, `-mx=1` reduces the memory needed for creating 7z archives.

`limits` accepts `memoryBytes`, `maxInputBytes`, `maxOutputBytes`, `maxFileBytes`,
`maxOpenFiles`, `maxOperations` and `timeoutMs`. Defaults are a 256 MiB Wasm
memory ceiling, 512 MiB input/output/file-write budgets, 64 open files, one
million filesystem operations and a five-minute deadline. Shell memory,
input and output accounting also applies. Cancellation retires the worker.
Filesystem writes completed before failure or cancellation remain in SafeFS.
The worker's JavaScript heap and compiled code require a host memory limit.

Preload trusted runtime assets before sealing host filesystem access. Browser
hosts must serve those assets, enable cross-origin isolation and permit
`blob:` workers. The adapter uses the shared Safe Bash WASM runtime.

The TypeScript adapter is MIT licensed. The bundled 7-Zip engine retains its
LGPL license, BSD notices and unRAR restriction; the full notices and LGPL text
are included in `dist/runtime/THIRD_PARTY_LICENSES.txt`. The pinned upstream
source and build recipe are available in this package's repository directory.
