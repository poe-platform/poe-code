# zcmp

Check whether two gzip archives represent the same bytes even when their compressed files differ. `zcmp` compares decoded contents, saving a verification script from creating and managing temporary extracted copies.

Plain inputs work too, so the same check can compare an archive against its uncompressed counterpart. With one file, `zcmp` removes `.gz`, `-gz`, `.z`, `-z`, `.Z`, `-Z`, `.tgz`, or `.taz` to find that counterpart; for example, `zcmp archive.tgz` compares with `archive`. A single plain filename or `-` reports an unknown compressed extension. Pass two operands to compare against stdin explicitly.

```mermaid
flowchart LR
    Need["Compressed or plain versions of a file"] --> Action["zcmp: compare decoded bytes"]
    Action --> Result["Equality result for the actual content"]
```

| Task              | Command              |
| ----------------- | -------------------- |
| Compare two files | `zcmp old.gz new.gz` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { zcmpCommands } from "@poe-platform/safe-bash/commands/zcmp";

shell.use(zcmpCommands());
const result = await shell.exec("zcmp old.gz new.gz");
console.log(result.stdout);
```

## Behavior and limits

Underlying comparison options are accepted. Pass one or two file operands; extra operands report an error with status 2. Use `-i` or `--ignore-initial` for byte offsets instead of positional skips. Comparisons always use the built-in sandboxed `cmp`; the `CMP` environment variable does not select another program. With two operands, only stdin and names matching GNU gzip’s compressed suffix patterns are decoded; other files are compared as raw bytes, even if they contain gzip data. Plain data passes through for the selected inputs. With one archive, decompression is strict and its inferred counterpart is always read raw. `maxDecodedBytes` bounds cumulative decoded and raw input bytes. The source files remain unchanged. Difference and EOF reports label decoded inputs as `-`, or `/dev/fd/5` and `-` when both inputs are decoded, matching GNU’s descriptor-based comparison. These are display labels; no host descriptors or temporary files are used. `--help` describes the single-file form and `--version` identifies zcmp.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
