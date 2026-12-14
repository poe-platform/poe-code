# cal

Put dates in context when a script or agent is planning work. `cal` supplies a text calendar for a month, nearby months, or a year, so a schedule can show which weekday each date falls on without a browser or calendar attachment.

Choose the week start and rendered span to suit the report you are preparing.

```mermaid
flowchart LR
    Input["Dates being considered for a schedule"] --> Action["Arrange days into calendar weeks"]
    Action --> Result["A calendar to include in the plan"]
```

| Task                  | Use              |
| --------------------- | ---------------- |
| Show a month          | `cal 12 2026`    |
| Start weeks on Monday | `cal -M 12 2026` |
| Show a full year      | `cal -y 2026`    |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { calCommands } from "@poe-platform/safe-bash/commands/cal";

shell.use(calCommands());
const result = await shell.exec("cal 12 2026");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`ncal` uses vertical weekday rows; `-M` selects Monday-first weeks. `-j` shows day-of-year numbers and `SOURCE_DATE_EPOCH` makes default dates reproducible. Years must remain within 1–9999. The calendar omits September 3–13, 1752 for the configured reformation. `limits.maxMonths` bounds the complete rendered span and defaults to unlimited.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
