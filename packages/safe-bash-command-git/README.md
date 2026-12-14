# git

Version files directly in the virtual filesystem. Create repositories, inspect changes, and work with branches and commits through a Rust engine compiled to WebAssembly.

```mermaid
flowchart LR
    Input["Virtual working tree and repository"] --> Command["git"]
    Command --> Output["Git history and working changes"]
```

| Task                | Use                |
| ------------------- | ------------------ |
| Create a repository | `git init -b main` |
| Inspect changes     | `git status`       |
| Review a diff       | `git diff`         |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { gitCommands } from "@poe-platform/safe-bash/commands/git";

shell.use(gitCommands());
const result = await shell.exec("git init -b main");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

The Rust/WASM engine operates on the supplied filesystem and supports Node and portable Worker profiles without starting a host Git process. Remote operations require the configured HTTP transport and credentials. Set repository identity before creating commits.

Merge, stash, patch, archive, and other operations follow their supported virtual profiles. Unrelated histories require `--allow-unrelated-histories`; rejected multi-file `git apply` leaves the worktree unchanged. Limits cover entries, bytes, depth, and HTTP requests/bytes.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
