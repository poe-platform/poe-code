# sort

Order text records, remove duplicate keys, or merge sorted inputs. Use numeric, version, locale, and keyed sorting in virtual shell pipelines.

```mermaid
flowchart LR
    Input["Unsorted or sorted records"] --> Command["sort"]
    Command --> Output["Ordered records"]
```

| Task                   | Command               |
| ---------------------- | --------------------- |
| Sort lines             | `sort names.txt`      |
| Sort numbers           | `sort -n numbers.txt` |
| Remove duplicate lines | `sort -u names.txt`   |
| Check ordering         | `sort -c names.txt`   |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { sortCommands } from "@poe-platform/safe-bash/commands/sort";

shell.use(sortCommands());
const result = await shell.exec("sort names.txt");
console.log(result.stdout);
```

## Behavior and limits

General sorting spills runs through caller-authorized scratch storage. By default, live stores share SafeFS’s storage-cache allowance and the working budget is twice that allowance. Use `-S` / `--buffer-size` to set a budget of at least 1 MiB. Merge fan-in defaults to 16; input bytes and records are unlimited unless capped. Working budgets control batching and caches, not total process memory. Oversized locale comparisons still materialize complete strings.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
