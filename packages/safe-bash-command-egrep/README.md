# egrep

Collect several related kinds of log entry in one search. `egrep` enables extended patterns such as alternatives and grouped expressions, so a script can select error families without running a separate search for each term.

It also provides the expected command name for workflows that already express their pattern searches with `egrep`.

```mermaid
flowchart LR
    Input["Logs and a pattern covering related events"] --> Action["Match extended alternatives and groups"]
    Action --> Result["Relevant lines for the next diagnostic step"]
```

| Task               | Use                                  |
| ------------------ | ------------------------------------ |
| Match alternatives | `egrep 'error\|warning' /log.txt`    |
| Show line numbers  | `egrep -n 'error\|warning' /log.txt` |
| Ignore case        | `egrep -i 'error\|warning' /log.txt` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { egrepCommands } from "@poe-platform/safe-bash/commands/egrep";

shell.use(egrepCommands());
const result = await shell.exec("egrep 'error|warning'", {
  stdin: "info: ok\nwarning: check\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

This alias selects the grep engine's extended-pattern mode. Use `fgrep` for literal text or `grep` for explicit mode selection. Regex execution follows the configured executor and its limits; matching uses the supplied virtual files and streams. See [grep](../safe-bash-command-grep/README.md) for binary-input behavior and supported regex features.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
