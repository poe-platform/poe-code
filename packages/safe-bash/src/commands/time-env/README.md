# Time and environment

Read the invocation environment, format dates, and wait within a shell workflow.

```mermaid
flowchart LR
    Input["Virtual files or stdin"] --> Work["Time and environment"]
    Work --> Output["Streams or virtual files"]
```

## Register the family

With an existing `Shell` instance:

```ts
import { timeEnvCommands } from "@poe-platform/safe-bash/commands/time-env";

shell.use(timeEnvCommands());
```

Then run a command through `shell.exec()`:

```sh
date -u +%Y-%m-%d
```

The family can receive an explicit clock, default timezone, scheduler, and limits. printenv sees the invocation environment rather than acquiring host credentials.

Register a family once. If a broader plugin already installed these names, use its configuration or explicitly choose replacement rather than registering duplicates.

## Command guides

- [date](../../../../safe-bash-command-date/README.md)
- [sleep](../../../../safe-bash-command-sleep/README.md)
- [printenv](../../../../safe-bash-command-printenv/README.md)
