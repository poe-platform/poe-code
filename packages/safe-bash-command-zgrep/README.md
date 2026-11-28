# zgrep

Use `zgrep` to search gzip-compressed or plain files without unpacking them.

```ts
import { zgrepCommands } from "safe-bash-command-zgrep";
shell.use(zgrepCommands());
```

Accepts grep search options and a cumulative `maxDecodedBytes` limit.
Use `--help` for common options; recursive, directory and device traversal are unsupported.
Use `--version` or `-V` to identify the Safe Bash implementation without decoding input.

The first `--help` or `--version` request takes effect before deferred grep
option validation. Options that consume values and the `--` terminator keep
help-like patterns from being interpreted as information requests.
