# Dates and calendars for virtual shells

Parse human date expressions and format calendar values in a chosen timezone. Safe Bash’s date and calendar commands share this engine so scripts can work with UTC, fixed offsets, IANA zones, and POSIX daylight-saving rules.

```mermaid
flowchart LR
    A["Date expression and timezone"]
    B["Parse calendar value"]
    C["Formatted date or calendar"]
    A --> B --> C
```

| Input                        | Meaning                                 |
| ---------------------------- | --------------------------------------- |
| `2024-01-05 tomorrow 10:00`  | Relative adjustment of an explicit date |
| `Fri, 5 Jan 2024`            | Date with a weekday prefix              |
| `Jan 5`                      | Date in the current virtual year        |
| `EST5EDT,M3.2.0/2,M11.1.0/2` | POSIX timezone transitions              |

## Use it

Register [date](../safe-bash-command-date/README.md) in Safe Bash, then format an explicit UTC date:

```sh
TZ=UTC date -d "2024-01-05 tomorrow 10:00" "+%Y-%m-%d %H:%M"
```

Calendar rendering is available through [cal](../safe-bash-command-cal/README.md).

## Behavior and limits

Unknown timezone names fall back to UTC. Abbreviations such as EST and PDT are fixed offsets, regardless of season. A POSIX DST name without rules uses second-Sunday-in-March and first-Sunday-in-November transitions at 02:00. `%Z` uses timezone-data abbreviations with the runtime Intl label as fallback.

See [Safe Bash](../safe-bash/README.md) for environment and shell setup.
