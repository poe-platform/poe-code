# zgrep

Use `zgrep` to search gzip-compressed or plain files without unpacking them.

```ts
import { zgrepCommands } from "safe-bash-command-zgrep";
shell.use(zgrepCommands());
```

Accepts grep search options and a cumulative `maxDecodedBytes` limit.
Use `--help` for common options; recursive, directory and device traversal, include/exclude filters, and NUL delimiters (`-z`/`-Z`) are unsupported.
Use `--version` or `-V` to identify the Safe Bash implementation without decoding input.
Even with `-m0`, missing inputs and invalid gzip headers report errors. No match
count is printed. File listings (`-l` and `-L`) identify standard input as `-`.
Listing options take precedence over `-q`, and `-l` takes precedence over `-L`.
At `-m0`, unused regular expressions are not compiled; pattern files are still read.

The first `--help` or `--version` request takes effect before deferred grep
option validation. Options that consume values and the `--` terminator keep
help-like patterns from being interpreted as information requests.
