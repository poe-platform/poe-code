# Ruby for Safe Bash

Keep a Ruby data-processing script inside the same workflow as your shell commands. This plugin gives it access to virtual files, stdin, and pipes, so it can transform records or generate a report without moving inputs onto the host filesystem.

Ruby 4.0.0 is bundled as WASI through [ruby.wasm](https://github.com/ruby/ruby.wasm). A Node or Bun application can provide the interpreter without requiring a host Ruby installation or runtime download.

```mermaid
flowchart LR
    Need["Virtual records and a Ruby script"] --> Action["Bundled Ruby with selected libraries"]
    Action --> Result["Transformed records or a generated report"]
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

Caller-provided `GEM_HOME` and `GEM_PATH` take precedence, including empty values. When omitted, they default to the selected library bundle and Ruby's bundled gems. Use `--disable-gems` (also via `RUBYOPT`) to disable automatic RubyGems loading; an explicit `-rrubygems` still loads it.

Each invocation gets a fresh interpreter and gem state. Files persist in the caller's filesystem. The module also exports `createRubyCommand`, `createRubyCommands`, `RubyCommandsOptions`, `RubyLibrary`, and `RubyLimits`. Registration requires `replace: true` when replacing an existing command.

Computational `Thread.new` blocks share guest objects and files. Fiber-backed handles support `join` (including timeouts), `value`, `alive?`, and `status`; `Thread.pass` and Ruby execution checkpoints schedule them within one interpreter. Join propagates a block's exception. These threads use the same memory, I/O, and cancellation budgets as the main script. They do not provide OS parallelism or the full native Thread API, such as native thread identifiers and blocking thread synchronization.

## Runtime boundaries

The adapter runs on Node and Bun. Selected gems supplement Ruby's bundled standard/default libraries; there is no gem installer or guest network access. Host process creation and Ruby subprocess execution are intentionally unsupported: `system`, `spawn`, backticks, `exec`, `IO.popen`, and `fork` raise `NotImplementedError`. Run other commands in the surrounding Safe Bash script and exchange data through pipes or virtual files. There is no fallback to the host shell. WASI also does not supply sockets or arbitrary native extensions. Bundled runtime and gem files are read-only.

Default limits include 256 MiB guest linear memory, 32 MiB arguments plus gem payloads, 1 MiB combined output, 64 MiB input/file transfers and per-file size, 1,000,000 WASI calls, 128 descriptors, and 10,000 directory entries. `timeoutMs` is optional. Memory must be a multiple of 64 KiB; it does not include all host/worker allocations. Cancellation interrupts CPU loops and closes the worker and cooperative resources.

Regular-file descriptors support positioned reads and writes and changing append/nonblocking/synchronization flags. Directory iteration supports seeking to saved positions. A positioned write in append mode appends without moving the descriptor cursor.

Bundled PStore supports commit, reopen, update, and abort against virtual files, including atomic file replacement with `ultra_safe = true`. `File#flock` uses the backend's advisory locking capability, coordinating shared readers and exclusive writers across invocations and file aliases. Locks belong to each open file and are released on unlock, close, interpreter exit, or cancellation. Exclusive locks require backend write access; backends without locking support report `ENOTSUP`. Each locked file retains one additional backend handle until unlock or close.

Filesystem capabilities depend on the supplied backend. `File.utime` and `File.lutime` preserve nanosecond timestamps when the backend supports timestamp changes. WASI preview1 has no POSIX permission or ownership fields: Ruby reports zero permission bits, uid, and gid instead of backend metadata; the backend still enforces file access permissions. Relative directory-descriptor operations retain their directory across renames and pathname replacement, with traversal confined to that directory. Ruby's WASI behavior can differ from desktop Ruby, including temporary-directory permission checks.

See [Ruby libraries](../safe-bash-ruby-libraries/README.md) for supported gems and [Safe Bash](../safe-bash/README.md) for shell setup.
