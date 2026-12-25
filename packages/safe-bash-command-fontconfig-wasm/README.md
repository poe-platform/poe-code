# Fontconfig Wasm for Safe Bash

Discover, match and inspect fonts in your application's SafeFS filesystem using
upstream Fontconfig 2.16.0. No host Fontconfig executable is needed.

| Command | Use |
| --- | --- |
| `fc-list` | List fonts available through your configuration |
| `fc-match` | Find fonts matching a pattern |
| `fc-scan` | Scan font files or directories |
| `fc-query` | Inspect patterns in a font file |
| `fc-cache` | Build font caches in the virtual filesystem |
| `fc-pattern` | Parse and format font patterns |

Register the plugin with a Safe Bash shell:

```ts
import { Shell } from '@poe-platform/safe-bash/shell';
import {
  fontconfigCommands,
  preloadFontconfigWasm,
} from '@poe-platform/safe-bash/commands/fontconfig';

await preloadFontconfigWasm();
const shell = new Shell({ fs, cwd: '/' }).use(fontconfigCommands());
```

Here `fs` is your supplied SafeFS filesystem. The standalone package
`@poe-platform/safe-bash-command-fontconfig-wasm` exports the same
`fontconfigCommands()`, `createFontconfigCommands()` and
`preloadFontconfigWasm()` functions. `createFontconfigCommands()` returns all six
command definitions for custom registration. Both factories take no options;
registration fails if a command name is already registered.

Supply your own font bytes and configuration. For example, with the shell above
and `fontBytes` containing a TrueType font as a `Uint8Array`:

```ts
import { mkdirFusePath, writeFuseFile } from '@poe-platform/safe-fs/core';

await mkdirFusePath(fs, '/fonts', { recursive: true });
await mkdirFusePath(fs, '/cache', { recursive: true });
await writeFuseFile(fs, '/fonts/custom.ttf', fontBytes);
await writeFuseFile(fs, '/fonts.conf', new TextEncoder().encode(
  '<fontconfig><dir>/fonts</dir><cachedir>/cache</cachedir></fontconfig>',
));

try {
  const result = await shell.exec('FONTCONFIG_FILE=/fonts.conf fc-list');
  if (result.exitCode !== 0) throw new Error(result.stderr);
  console.log(result.stdout);
  await shell.exec('FONTCONFIG_FILE=/fonts.conf fc-match sans-serif');
  await shell.exec('fc-scan /fonts/custom.ttf');
} finally {
  await shell.dispose();
}
```

Fonts, configuration and caches belong to the caller's filesystem. Host fonts
and `/etc/fonts` are not mounted automatically. `FONTCONFIG_FILE` selects your
virtual configuration; the `<dir>` and `<cachedir>` paths refer to SafeFS.

The shared runtime supports Node.js, Bun, browsers and browser Web Workers with
workers, shared memory and dynamic WebAssembly compilation. Use Node.js 22+ for
the public Safe Bash package. Browser hosts must serve the runtime assets,
enable cross-origin isolation with `Cross-Origin-Opener-Policy: same-origin`
and `Cross-Origin-Embedder-Policy: require-corp`, and allow `blob:` workers in
their content security policy.

`preloadFontconfigWasm(directory?, readWasm?)` loads trusted `fontconfig.cjs` and
`fontconfig.wasm` assets from `./runtime/` beside the built module by default.
Pass a directory URL to relocate them, and an optional Wasm byte loader to
supply a `Uint8Array` or a promise of one. The first call caches the runtime;
preload it before sealing host filesystem access or running commands. Each
invocation uses a disposable worker and fresh Wasm memory.

The [implementation](src/index.ts) fixes the Wasm memory ceiling at **128 MiB**
and the input budget at **256 MiB**. These factories do not expose limit
overrides. The [shared runtime](../safe-bash-media-wasm/README.md) also bounds
output, file writes, open files, filesystem operations and elapsed time; worker
JavaScript heaps and compiled code need a separate host memory limit.

FreeType keeps a **64 KiB read window per open font stream** inside the guest.
Repeated metric reads reuse that window through the existing virtual filesystem;
fonts larger than the guest memory ceiling continue to stream. The buffer is
freed when the stream closes, and allocation failure closes the opened file.

[Pinned upstream sources and checksums](sources.lock.json) cover Fontconfig,
FreeType, Expat and the build tool gperf. The [build helper](scripts/build.py)
pins Emscripten and copies Fontconfig, FreeType, Expat and Emscripten license
notices into `dist/licenses/`. The wrapper uses the [MIT license](LICENSE).
