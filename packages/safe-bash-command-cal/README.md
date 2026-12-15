# cal

Put dates in context when a script or agent is planning work. `cal` supplies a text calendar for a month, nearby months, or a year, so a schedule can show which weekday each date falls on without a browser or calendar attachment.

Choose the week start and rendered span to suit the report you are preparing. `LC_ALL`, `LC_TIME`, then `LANG` select localized month names, month operands, weekday labels, and the default week start. Unset or unsupported locales use English Sunday-first output. `TZ` selects the current local month and year using named or POSIX time zones; unset `TZ` uses UTC. These settings come from the virtual shell, not the host.

```mermaid
flowchart LR
    Input["Dates being considered for a schedule"] --> Action["Arrange days into calendar weeks"]
    Action --> Result["A calendar to include in the plan"]
```

| Task                  | Use              |
| --------------------- | ---------------- |
| Show a month          | `cal 12 2026`    |
| Start weeks on Monday | `cal -m 12 2026` |
| Show a full year      | `cal -y 2026`    |
| Show twelve months    | `cal -Y 9 2026` |
| Use weekday rows     | `cal -v 9 2026` |
| Choose months per row | `cal -Y -c 2 9 2026` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { calCommands } from "@poe-platform/safe-bash/commands/cal";

shell.use(calCommands());
const result = await shell.exec("cal 12 2026");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

A single month name (`cal August`), timestamp (`cal "2026-08-31 12:00:00"`), or relative date (`cal tomorrow`, `cal +2days`, `cal "1 week ago"`) selects that month. A single numeric operand still selects a whole year. `ncal -m 8f` selects the next August and `ncal -m 8p` the previous August, using the virtual current date and time zone.

`cal -m` (or `--monday`) starts weeks on Monday. `ncal` uses vertical weekday rows and keeps BSD `-m <month>` selection; `-M` selects Monday-first weeks in either command. `-v`/`--vertical`, `-Y`/`--twelve`, and `-c`/`--columns` select weekday rows, twelve months from the selected month, and months per row. `--columns=auto` uses three columns because command output is a stream without a terminal width. `-j` shows day-of-year numbers and `SOURCE_DATE_EPOCH` makes default dates reproducible. Years must remain within 1–9999. By default the calendar omits September 3–13, 1752. `--iso` (or `--reform=gregorian`) uses Gregorian dates throughout; `-J` (or `--reform=julian`) uses Julian dates throughout, including February 29, 1900. `--reform=1752` restores the default. `ncal -s IT` selects Italy’s October 1582 reform; `ncal -p` lists the supported country codes and their last Julian dates, marking the selected country (US by default). Use `ncal -S` or `--sunday` for Sunday-first rows. `limits.maxMonths` bounds the complete rendered span and defaults to unlimited.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
