# Time and environment

Make a script's inputs and timing explicit: inspect its environment, run with selected variables, format timestamps, or pause between steps. These commands keep routine workflow control in shell syntax instead of pushing it into the surrounding application.

```mermaid
flowchart LR
    Input["Workflow settings and timing needs"] --> Work["Select variables, format dates, or wait"]
    Work --> Output["Explicit inputs and timing for script steps"]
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
