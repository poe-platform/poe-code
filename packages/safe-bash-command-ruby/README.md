# Ruby for Safe Bash

Run Ruby scripts against your shell's virtual files, stdin and pipes. The package
includes Ruby 4.0.0 compiled to WASI by [ruby.wasm](https://github.com/ruby/ruby.wasm),
with no host Ruby installation or runtime download.

```ts
import { rubyCommands } from '@poe-platform/safe-bash-command-ruby';
import { csv, chunkyPng } from '@poe-platform/safe-bash-ruby-libraries';

shell.use(rubyCommands({ libraries: [csv, chunkyPng] }));
await shell.exec(`ruby -e 'require "csv"; puts CSV.generate_line(["hello", 42])'`);
await shell.exec('ruby /report.rb input.csv');
```

| Command | Usage |
| --- | --- |
| `ruby` | Script files, `-e` expressions, `-` for stdin, normal Ruby arguments |

Exports `createRubyCommand`, `createRubyCommands`, `rubyCommands`,
`RubyCommandsOptions`, `RubyLibrary` and `RubyLimits`. Use `replace: true` to
replace an existing registration. Each invocation gets a fresh interpreter and
gem state; files belong to the caller's filesystem. Selected gems are added to
Ruby's bundled standard and default libraries. No gem installer or guest network access is provided.

```ts
rubyCommands({ limits: { timeoutMs: 5000, memoryBytes: 256 * 1024 * 1024 } });
```

Defaults bound WASM memory to 256 MiB, arguments plus gem payloads to 32 MiB,
combined stdout/stderr to 1 MiB, input and file transfers to 64 MiB each, each file
size to 64 MiB, WASI calls to 1,000,000, descriptors to 128 and directory entries
to 10,000. `timeoutMs` is optional. Memory must be a multiple of 64 KiB; the limit
covers guest linear memory, not all host/worker allocations. Shell cancellation
interrupts CPU loops, including loops inside `rescue` or `ensure`, and closes
the worker and cooperative filesystem and stream resources.

This adapter runs on Node and Bun. WASI does not provide fork, native processes,
sockets, or arbitrary native extensions. Bundled runtime and gem files are
read-only. File and directory capabilities depend on the supplied filesystem;
relative operations through a directory descriptor after its path is renamed
are not supported. Ruby's WASI platform can differ from desktop Ruby, including
temporary-directory permission checks. See the gem bundle for tested workflows.
