# xmllint WebAssembly

Run upstream libxml2 2.13.8 `xmllint` against SafeFS files on Node, Bun and browsers.

- Parse, format and canonicalize XML.
- Evaluate XPath 1.0 expressions.
- Validate DTDs, XML Schema and Relax NG.
- Resolve local XInclude documents through SafeFS.
- Bound memory and output with the shared Wasm runtime.

```ts
import { xmllintCommands } from '@poe-platform/safe-bash-command-xmllint-wasm';

shell.use(xmllintCommands());
await shell.exec('xmllint --xpath "count(//item)" catalog.xml');
await shell.exec('xmllint --noout --schema catalog.xsd catalog.xml');
```

The runtime has no host filesystem or network access. XML external references resolve only through the supplied SafeFS filesystem; HTTP and FTP support are disabled. Compressed XML and loadable native modules are not included.

Register with an existing Safe Bash shell. Use `xmllintCommands({ replace: true })` to replace its current command. `createXmllintCommand`, `createXmllintCommands` and `preloadXmllintWasm` are also exported. Preload trusted assets before sealing host filesystem access.

Each invocation uses a disposable worker. The shared runtime bounds Wasm memory, input, output, file writes, open files, filesystem operations and elapsed time. Its default Wasm ceiling is 256 MiB; worker JavaScript memory and compiled code also need a host memory limit. The upstream XPath evaluator includes periodic interrupt checks for Bun cancellation.

Browser hosts must serve the runtime assets, enable cross-origin isolation for shared memory, and permit `blob:` workers in their content security policy. Upstream and Emscripten licenses ship with the runtime.
