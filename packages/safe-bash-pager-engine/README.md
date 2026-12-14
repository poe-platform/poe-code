# Read text with less and more

Provide familiar `less` and `more` entrypoints inside Safe Bash. The pager engine shares virtual-file reading and resource settings between both commands, making them useful in scripted inspection workflows.

```mermaid
flowchart LR
    A["Virtual files or stdin"]
    B["less / more command"]
    C["Text output"]
    A --> B --> C
```

- Shared `createPagerCommand("less" | "more", options)` factory.
- Common `PagerOptions`, `PagerLimits`, and compatibility aliases.
- Input comes from the shell’s filesystem and streams.

## Use it

Register [less](../safe-bash-command-less/README.md) or [more](../safe-bash-command-more/README.md), then read a file:

```sh
less report.txt
more report.txt
```

## Behavior and limits

Use the command pages for supported flags and display behavior. These virtual commands do not launch the host’s interactive pager. Configure the command’s resource limits for large inputs.

See [Safe Bash](../safe-bash/README.md) for registration and execution.
