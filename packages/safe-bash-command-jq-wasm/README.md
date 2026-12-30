# Jq Wasm for Safe Bash

Query and reshape JSON with the upstream jq language, including generators, modules, and Oniguruma regular expressions.

| Command | Use |
| --- | --- |
| `jq` | JSON filtering, aggregation, modules, and regular expressions |

```ts
import { jqCommands, preloadJqWasm } from "@poe-platform/safe-bash-command-jq-wasm";

await preloadJqWasm();
shell.use(jqCommands({ replace: true }));
const result = await shell.exec("jq '.items | map(.price) | add' /data.json");
console.log(result.stdout);
```

Register with an existing Safe Bash shell. `replace: true` replaces commands with
matching names; omit it when those names are not registered. Individual
`create<Name>Command` factories and `createJqCommands` are also exported.

The runtime is built from the official jq 1.8.2 source release with pinned
checksums. It runs on Node.js, Bun, browsers and Web Workers through the Safe Bash Wasm worker runtime.
No host executable or third-party Wasm distribution is required. Upstream and
library licenses are included in `dist/runtime/THIRD_PARTY_LICENSES.txt`.

The build uses the Oniguruma sources distributed in the official jq release. Filters, modules, and input files use SafeFS.
It backports jq's dependency-order fix for transitive imports and includes,
while retaining circular-import diagnostics.

`localtime` and `strflocaltime` honor the command's `TZ`: fixed POSIX offsets
such as `JST-9` and `EST5`, POSIX daylight-saving rules such as
`EST5EDT,M3.2.0/2,M11.1.0/2`, and IANA zones such as `Asia/Tokyo` and
`America/New_York`. POSIX rules support month/week/day and Julian day forms,
explicit DST offsets, and transition times. Named zones use the host's Intl
timezone database. UTC date functions remain independent of `TZ`.
Numeric `strflocaltime` inputs retain their instant and offset during repeated
local hours. Ambiguous calendar arrays continue to select the earlier occurrence.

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
