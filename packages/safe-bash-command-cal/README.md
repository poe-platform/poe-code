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
| Show week numbers / select a week | `cal -w 1 2021` / `cal --week=20 2021` |
| Start weeks on Monday | `cal -m 12 2026` |
| Show a full year      | `cal -y 2026`    |
| Show twelve months    | `cal -Y 9 2026` |
| Use weekday rows     | `cal -v 9 2026` |
| Choose months per row | `cal -Y -c 2 9 2026` |
| Find Western / Orthodox Easter | `ncal -e 2026` / `ncal -o 2026` |
| Highlight a selected day | `cal --color=always 2 9 2026` |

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

`cal -m` (or `--monday`) starts weeks on Monday. `ncal` uses vertical weekday rows and keeps BSD `-m <month>` selection; `-M` selects Monday-first weeks in either command. `-v`/`--vertical`, `-Y`/`--twelve`, and `-c`/`--columns` select weekday rows, twelve months from the selected month, and months per row. `--columns=auto` uses three columns because command output is a stream without a terminal width. `-j` shows day-of-year numbers and `SOURCE_DATE_EPOCH` makes default dates reproducible. Years must remain within 1–9999. By default the calendar omits September 3–13, 1752. `--iso` (or `--reform=gregorian`) uses Gregorian dates throughout; `-J` (or `--reform=julian`) uses Julian dates throughout, including February 29, 1900. `--reform=1752` restores the default. `ncal -s IT` selects Italy’s October 1582 reform; `ncal -p` lists the supported country codes and their last Julian dates, marking the selected country (US by default). Use `ncal -S` or `--sunday` for Sunday-first rows. `cal -w` adds week numbers in either layout: Sunday-first uses US numbering (January 1 is in week 1), and Monday-first uses ISO numbering. `--week=<number>` or `-w<number>` selects the week’s month when given a year alone; an explicit month is preserved. Invalid or absent weeks report an error. The selected week number is highlighted when color is enabled. `ncal -w` adds ISO week numbers only to columns starting after the selected reform; earlier columns have blank week cells, including with `-j`. `limits.maxMonths` bounds the complete rendered span and defaults to unlimited.

`ncal -e` prints Western Easter and `ncal -o` prints Orthodox Easter. Add `-J` to display Orthodox Easter in the Julian calendar. Before 1583, both modes use Orthodox Easter. Incompatible BSD selections such as `ncal -3 -A 2` or `ncal -y -m 9` report an error.

Today is highlighted when stdout is a virtual terminal. `--color=always` also highlights streamed output, `--color=never` keeps output plain, and `--color=auto` is the default. `-H yyyy-mm-dd` selects a date to highlight without changing the displayed month; a three-part day/month/year operand selects and highlights that day. `-h`/`--no-highlight` disables highlighting in every color mode.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
