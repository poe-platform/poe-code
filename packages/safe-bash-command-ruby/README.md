# Ruby for Safe Bash

Run Ruby scripts over your shell's virtual files, stdin, and pipes. The command includes Ruby 4.0.0 compiled to WASI by [ruby.wasm](https://github.com/ruby/ruby.wasm), so it needs no host Ruby installation or runtime download.

```mermaid
flowchart LR
    Script["Ruby script and selected gems"] --> Runtime["Fresh Ruby WASI interpreter"]
    Files["Virtual files and shell streams"] --> Runtime
    Runtime --> Result["Output and virtual file changes"]
```

| Task                   | Command                                                          |
| ---------------------- | ---------------------------------------------------------------- |
| Evaluate Ruby          | `ruby -e 'puts 6 * 7'`                                           |
| Run a virtual script   | `ruby /report.rb input.csv`                                      |
| Read source from stdin | `ruby -`                                                         |
| Use a selected library | `ruby -e 'require "csv"; puts CSV.generate_line(["hello", 42])'` |

## Add Ruby to a shell

In a Node host with Safe Bash and the companion library bundle available:

```ts
import { rubyCommands } from "@poe-platform/safe-bash/commands/ruby";
import { csv, chunkyPng } from "@poe-platform/safe-bash-ruby-libraries";

// shell is your configured Safe Bash instance.
shell.use(
  rubyCommands({
    libraries: [csv, chunkyPng],
    limits: { timeoutMs: 5000, memoryBytes: 256 * 1024 * 1024 }
  })
);
console.log(
  (await shell.exec(`ruby -e 'require "csv"; puts CSV.generate_line(["hello", 42])'`)).stdout
);
```

Each invocation gets a fresh interpreter and gem state. Files persist in the caller's filesystem. The module also exports `createRubyCommand`, `createRubyCommands`, `RubyCommandsOptions`, `RubyLibrary`, and `RubyLimits`. Registration requires `replace: true` when replacing an existing command.

## Runtime boundaries

The adapter runs on Node and Bun. Selected gems supplement Ruby's bundled standard/default libraries; there is no gem installer or guest network access. WASI does not supply fork, subprocesses, sockets, or arbitrary native extensions. Bundled runtime and gem files are read-only.

Default limits include 256 MiB guest linear memory, 32 MiB arguments plus gem payloads, 1 MiB combined output, 64 MiB input/file transfers and per-file size, 1,000,000 WASI calls, 128 descriptors, and 10,000 directory entries. `timeoutMs` is optional. Memory must be a multiple of 64 KiB; it does not include all host/worker allocations. Cancellation interrupts CPU loops and closes the worker and cooperative resources.

Filesystem capabilities depend on the supplied backend. Relative directory-descriptor operations after a rename are unsupported. Ruby's WASI behavior can differ from desktop Ruby, including temporary-directory permission checks.

See [Ruby libraries](../safe-bash-ruby-libraries/README.md) for supported gems and [Safe Bash](../safe-bash/README.md) for shell setup.
