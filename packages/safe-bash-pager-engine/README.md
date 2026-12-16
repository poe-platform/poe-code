# Read text with less and more

Start reading a log at a known line or pattern instead of printing everything before it. The shared pager engine powers `less` and `more` with noninteractive output, so the relevant remainder can go straight to another command or an agent response.

Both commands read the shell's virtual files and reuse resource settings. Consult their supported options when choosing line selection, search, or numbering for a workflow.

```mermaid
flowchart LR
    A["A long log or report"]
    B["Choose a starting line or pattern"]
    C["Relevant remainder for inspection"]
    A --> B --> C
```

- Shared `createPagerCommand("less" | "more", options)` factory.
- Common `PagerOptions`, `PagerLimits`, and compatibility aliases.
- Unformatted file and stdin input streams byte for byte, so a downstream command such as `head` can stop large file reads early.

## Use it

Register [less](../safe-bash-command-less/README.md) or [more](../safe-bash-command-more/README.md), then read a file:

```sh
less report.txt
more report.txt
```

## Behavior and limits

Use `+LINE`, `+G` (last line), or `+/PATTERN` to select the starting point in the first file; use `++` instead of `+` to repeat the command for every file. Numbering and blank-line squeezing restart for each file. A missing pattern reports `Pattern not found`, retains the file output, and sets exit status 1. Use the command pages for other supported flags and display behavior. These virtual commands do not launch the host’s interactive pager. Unknown options and unsupported `+` commands fail before reading input. Tag lookup (`-t`) and logfile output (`-o`/`-O`) are unsupported. `-p` and `--pattern` require a pattern argument. Familiar display flags such as `-FRX` remain accepted for noninteractive output. Configure the command’s resource limits for large inputs.

See [Safe Bash](../safe-bash/README.md) for registration and execution.
