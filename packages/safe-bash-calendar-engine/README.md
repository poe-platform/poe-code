# Dates and calendars for virtual shells

Generate timestamps and calendar reports in the timezone a workflow actually needs. Safe Bash's date and calendar commands share this engine for human date expressions, UTC, fixed offsets, IANA zones, and POSIX daylight-saving rules.

Use it when a report must follow a customer's local day or a script must emit UTC timestamps. Command implementations can reuse date interpretation and formatting instead of maintaining separate timezone logic.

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
| `TZ="America/New_York" 2024-01-05 12:00` | Date interpreted in its embedded timezone |
| `next monday 10:00`         | Weekday with an explicit local time      |
| `third monday 1234`         | Third upcoming Monday at 12:34          |
| `12:34 UTC 2024-01-05 (report)` | Time, zone, and date in any order, with a comment |
| `Fri, 5 Jan 2024`            | Date with a weekday prefix              |
| `14nov2022` or `14 Nov 2022` | Day, month, and year with optional separators |
| `Sep. 5 2024` or `5 Sep. 2024` | Three-letter month with an optional dot |
| `Sept 5 2024` or `5 Sept 2024` | September date; month names ignore case |
| `Jan 5` or `1/5`                      | Date in the current virtual year        |
| `EST5EDT,M3.2.0/2,M11.1.0/2` | POSIX timezone transitions              |

## Use it

Register [date](../safe-bash-command-date/README.md) in Safe Bash, then format an explicit UTC date:

```sh
TZ=UTC date -d "2024-01-05 tomorrow 10:00" "+%Y-%m-%d %H:%M"
```

Calendar rendering is available through [cal](../safe-bash-command-cal/README.md).

## Behavior and limits

Unknown timezone names fall back to UTC. Abbreviations such as EST and PDT are fixed offsets, regardless of season. A standard abbreviation followed by `DST`, such as `EST DST`, adds one hour and stays fixed regardless of season. A POSIX DST name without rules uses second-Sunday-in-March and first-Sunday-in-November transitions at 02:00. `%Z` uses timezone-data abbreviations with the runtime Intl label as fallback. A zero offset whose abbreviation starts with `-` (such as `TZ=<-00>0`) denotes an unknown timezone: `%z` and its colon variants print negative zero, and `%Z` is empty.

Date display uses bundled GNU libc 2.39 `LC_TIME` data: localized names, `%c/%x/%X`, era (`%E`) and alternative numeral (`%O`) formats. Pass a POSIX locale name such as `fr_FR.UTF-8` to `formatDate`; C, POSIX, and unknown locales retain C formatting. Locale data never comes from host files. Commands that share a live-memory budget pass a `DateFormatMemory` scope as the eighth `formatDate` argument and keep it alive until the returned string has been consumed:

```ts
using memory = new DateFormatMemory(context.memoryBudget);
const value = formatDate(format, instant, zone, limits, locale, undefined, context.checkBudget, memory);
await write(value);
```

The formatter admits temporary strings and the joined result before allocation, counts UTF-16 storage separately from UTF-8 output limits, and releases temporary storage before returning. Disposing the scope releases the result, including when writing fails or is cancelled. Budget-free callers keep using the string-returning API.

`%%` prints a percent sign. Modified percent directives retain their literal text and GNU padding; `%5%` prints three spaces followed by `%5%`. Exact `%-N` uses the clock resolution passed as the sixth `formatDate` argument in nanoseconds (default: 1,000,000, matching `Date.now()`). `%N` retains nine digits and explicit widths keep their own precision.

Years beyond 9999 are accepted in calendar date strings and epoch timestamps within JavaScript’s Date range (±100,000,000 days from the epoch). Negative years can be supplied as epoch timestamps. `%F` prefixes positive years beyond 9999 with `+`, matching GNU date; explicit padding flags retain their requested format. The `+` flag zero-pads years and centuries, adding a positive sign for expanded values or widths: at the Unix epoch, `%+5Y` prints `+1970`, `%+3C` prints `+19`, and `%+12F` prints `+01970-01-01`. The sign counts toward the requested width; bare `%+` stays literal.

See [Safe Bash](../safe-bash/README.md) for environment and shell setup.
