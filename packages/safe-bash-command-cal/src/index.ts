import { calendarDay, calendarDays, historicalOptions } from "./calendar.js";
import { parseDate, TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { calendarLocale } from "./locale.js";
import { yieldTurn } from "safe-bash-contracts/yield";
import {
  commandRuntimeIdentity,
  writeText,
  type CommandContext,
  type CommandDefinition,
  type CommandResult,
  type VirtualShellPlugin,
} from "safe-bash-contracts";

export interface CalLimits {
  readonly maxArgumentBytes: number;
  readonly maxMonths: number;
}

export interface CalCommandsOptions {
  readonly replace?: boolean | undefined;
  readonly clock?: (() => Date) | undefined;
  readonly limits?: Partial<CalLimits> | undefined;
}

export type CalOptions = CalCommandsOptions;

export function settings(options: CalCommandsOptions = {}): CalLimits {
  const limits: CalLimits = {
    maxArgumentBytes: options.limits?.maxArgumentBytes ?? Infinity,
    maxMonths: options.limits?.maxMonths ?? Infinity,
  };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) {
      throw new RangeError(`${name} must be a positive safe integer or Infinity`);
    }
  }
  return limits;
}

const HELP_TEXT = `Usage:
 cal [options] [[[day] month] year]
 cal [options] [timestamp|monthname]

Display a calendar, or some part of it.

Options:
 -1, --one             show only a single month (default)
 -3, --three           show three months spanning the date
 -n, --months <num>    show num months starting with date's month
 -S, --span            span the date when displaying multiple months
 -s, --sunday          Sunday as first day of week
 -m, --monday          Monday as first day of week (cal); -M also accepted
 -v, --vertical        use vertical weekday rows
 -c, --columns <num>   months per row; auto uses the non-terminal default
 -b                    use oldstyle cal output for ncal
 -C                    switch to cal mode
 -N                    switch to ncal mode
 -J                    use the Julian calendar
     --iso             use the proleptic Gregorian calendar
     --reform <value>  1752, gregorian, iso, or julian
 -s <country>          select a country reform (ncal)
 -p                    list country reforms (ncal; default US)
 -j, --julian          use day-of-year (Julian) numbering
 -y, --year            show whole current year
 -Y, --twelve          show twelve months starting with the selected month
     --month <month>   show specified month (-m in ncal)
 -w, --week[=<num>]    show US or ISO-8601 week numbers
 -h, --no-highlight    turn off highlighting of today
     --help            display this help
     --version         display version
`;

const VERSION_TEXT = `cal (Sandbox VFS-ish/GNU util-linux) 2.40
`;

function parseMonthSpec(spec: string, locale: ReturnType<typeof calendarLocale>): number | undefined {
  if (/^\d+$/.test(spec)) {
    const n = Number(spec);
    return n >= 1 && n <= 12 ? n : undefined;
  }
  const lower = spec.toLocaleLowerCase(locale.name);
  for (let i = 0; i < locale.months.length; i++) {
    const m = locale.months[i]!.toLocaleLowerCase(locale.name);
    const short = locale.shortMonths[i]!.toLocaleLowerCase(locale.name);
    if (m === lower || short === lower || (lower.length >= 3 && m.startsWith(lower))) return i + 1;
  }
  return undefined;
}

function parseMonthOption(spec: string, locale: ReturnType<typeof calendarLocale>, bsd: boolean): { month: number; direction: string } | undefined {
  const suffix = spec.slice(-1).toLowerCase();
  const number = spec.slice(0, -1);
  const direction = bsd && (suffix === "f" || suffix === "p") && number.length > 0
    && [...number].every(char => char >= "0" && char <= "9") ? suffix : "";
  const month = parseMonthSpec(direction ? number : spec, locale);
  return month === undefined ? undefined : { month, direction };
}

function parseCalendarOperand(spec: string, locale: ReturnType<typeof calendarLocale>, zone: TimeZone, now: Date): { year: number; month: number } {
  const instant = BigInt(now.getTime()) * 1000000n;
  const month = parseMonthSpec(spec, locale);
  if (month !== undefined) return { year: zone.fields(instant).year, month };
  // util-linux spells a positive relative duration "1 week left" as well as "+1 week".
  return zone.fields(parseDate(spec.endsWith(" left") ? spec.slice(0, -5) : spec, zone, () => instant));
}

function parseColumnCount(value: string | undefined): number | undefined {
  // Command streams have no terminal width; util-linux uses three columns here.
  if (value === "auto") return 3;
  if (!value || [...value].some(char => char < "0" || char > "9")) return undefined;
  const count = Number(value);
  return Number.isSafeInteger(count) && count > 0 ? count : undefined;
}

function parseDateSpec(spec: string): { year: number; month: number } | undefined {
  const m = /^(\d{1,4})-(\d{1,2})(?:-\d{1,2})?$/.exec(spec);
  if (!m) return undefined;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (year < 1 || year > 9999 || month < 1 || month > 12) return undefined;
  return { year, month };
}

function isValidDay(spec: string, year: number, month: number, reform: number): boolean {
  return spec.length > 0 && [...spec].every(char => char >= "0" && char <= "9")
    && calendarDay(year, month, Number(spec), reform) !== undefined;
}

function firstCalendarMonth(
  year: number, month: number, count: number, wholeYear: boolean,
  beforeMonths: number, spanAround: boolean,
): number | undefined {
  const offset = wholeYear ? 0 : beforeMonths || (spanAround ? Math.floor((count - 1) / 2) : 0);
  const first = year * 12 + (wholeYear ? 0 : month - 1) - offset;
  const last = first + count - 1;
  return Number.isSafeInteger(first) && first >= 12 && last < 10000 * 12 ? first : undefined;
}

function dayOfYear(year: number, month: number, day: number, reform: number): number {
  // Ordinals retain nominal dates across omitted days of a reform.
  const leap = calendarDay(year, 2, 29, reform) !== undefined;
  const lengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return lengths.slice(0, month - 1).reduce((sum, length) => sum + length, day);
}

function isoWeekNumber(year: number, month: number, day: number): number {
  const d = new Date(Date.UTC(year, month - 1, day));
  d.setUTCFullYear(year);
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  yearStart.setUTCFullYear(d.getUTCFullYear());
  return Math.ceil((((d.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
}

function centerText(text: string, width: number): string {
  const padTotal = Math.max(0, width - text.length);
  const left = Math.floor(padTotal / 2);
  return " ".repeat(left) + text;
}

function renderMonthGrid(
  year: number,
  month: number,
  options: { reform: number; firstWeekday: number; locale: ReturnType<typeof calendarLocale>; julian: boolean; includeYearInHeader: boolean }
): { header: string; dayHeader: string; weeks: string[] } {
  const cellWidth = options.julian ? 3 : 2;
  const gridWidth = cellWidth * 7 + 6;
  const title = options.includeYearInHeader ? `${options.locale.months[month - 1]} ${year}` : options.locale.months[month - 1]!;
  const header = centerText(title, gridWidth);
  const orderedDays = [...options.locale.weekdays.slice(options.firstWeekday), ...options.locale.weekdays.slice(0, options.firstWeekday)];
  const dayHeader = orderedDays.map((d) => d.padStart(cellWidth, " ")).join(" ");

  const days = calendarDays(year, month, options.reform);
  const firstDow = (calendarDay(year, month, days[0]!, options.reform)! + 1) % 7;
  const startCol = (firstDow - options.firstWeekday + 7) % 7;

  const weeks: string[] = [];
  let row: string[] = Array.from({ length: startCol }, () => " ".repeat(cellWidth));

  for (const d of days) {
    const val = options.julian ? dayOfYear(year, month, d, options.reform) : d;
    row.push(String(val).padStart(cellWidth, " "));
    if (row.length === 7) {
      weeks.push(row.join(" ").padEnd(gridWidth, " "));
      row = [];
    }
  }
  if (row.length > 0) {
    while (row.length < 7) row.push(" ".repeat(cellWidth));
    weeks.push(row.join(" ").padEnd(gridWidth, " "));
  }
  while (weeks.length < 6) {
    weeks.push(" ".repeat(gridWidth));
  }

  return { header, dayHeader, weeks };
}

function renderVerticalNcalMonth(
  year: number,
  month: number,
  options: { reform: number; firstWeekday: number; locale: ReturnType<typeof calendarLocale>; julian: boolean; includeYearInHeader: boolean; showWeeks: boolean }
): string[] {
  const cellWidth = options.julian ? 3 : 2;
  const title = options.includeYearInHeader ? `${options.locale.months[month - 1]} ${year}` : options.locale.months[month - 1]!;
  const header = "    " + title.padEnd((cellWidth + 1) * 6, " ");
  const orderedDays = [...options.locale.weekdays.slice(options.firstWeekday), ...options.locale.weekdays.slice(0, options.firstWeekday)];

  const days = calendarDays(year, month, options.reform);
  const firstDow = (calendarDay(year, month, days[0]!, options.reform)! + 1) % 7;
  const startRow = (firstDow - options.firstWeekday + 7) % 7;

  const cols: (number | undefined)[][] = [];
  let curCol: (number | undefined)[] = Array.from({ length: 7 }, () => undefined);
  let r = startRow;
  for (const d of days) {
    curCol[r] = d;
    r++;
    if (r === 7) {
      cols.push(curCol);
      curCol = Array.from({ length: 7 }, () => undefined);
      r = 0;
    }
  }
  if (r > 0) {
    cols.push(curCol);
  }
  while (cols.length < 6) {
    cols.push(Array.from({ length: 7 }, () => undefined));
  }

  const lines: string[] = [header];
  for (let rowIdx = 0; rowIdx < 7; rowIdx++) {
    let line = orderedDays[rowIdx]!;
    for (let c = 0; c < 6; c++) {
      const d = cols[c]![rowIdx];
      if (d === undefined) {
        line += " ".repeat(cellWidth + 1);
      } else {
        const val = options.julian ? dayOfYear(year, month, d, options.reform) : d;
        line += " " + String(val).padStart(cellWidth, " ");
      }
    }
    lines.push(line);
  }

  if (options.showWeeks) {
    let weekLine = "  ";
    for (let c = 0; c < 6; c++) {
      const colDays: number[] = []; for (const x of cols[c]!) { if (x !== undefined) colDays.push(x); }
      if (colDays.length === 0) {
        weekLine += " ".repeat(cellWidth + 1);
      } else {
        const refDay = colDays[colDays.length - 1]!;
        const wn = isoWeekNumber(year, month, refDay);
        weekLine += " " + String(wn).padStart(cellWidth, " ");
      }
    }
    lines.push(weekLine);
  }

  return lines;
}

export function createCalCommand(options: CalCommandsOptions = {}): CommandDefinition {
  const lim = settings(options);
  return {
    name: "cal",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context: CommandContext): Promise<CommandResult> {
      context.signal.throwIfAborted();
      let rawArgs = context.args;
      let totalArgBytes = 0;
      for (const a of rawArgs) {
        totalArgBytes += a.length;
        if (totalArgBytes > lim.maxArgumentBytes) {
          await writeText(context.stderr, "cal: argument list too long\n");
          return { exitCode: 1 };
        }
      }

      const history = historicalOptions(context.command === "ncal" ? "ncal" : "cal", rawArgs);
      if (history.error) {
        await writeText(context.stderr, `cal: ${history.error}\n`);
        return { exitCode: 1 };
      }
      if (history.table !== undefined) {
        await writeText(context.stdout, history.table + "\n");
        return { exitCode: 0 };
      }
      rawArgs = history.args;
      const reform = history.reform;
      const isNcalDefault = context.command === "ncal";
      let verticalLayout = isNcalDefault;
      const locale = calendarLocale(context.env);
      let firstWeekday = locale.firstWeekday;
      let julian = false;
      let wholeYear = false;
      let spanMonths = 1;
      let explicitMonthCount = false;
      let columns: number | undefined;
      let spanAround = false;
      let showWeeks = false;
      let explicitMonth: ReturnType<typeof parseMonthOption>;
      let explicitDate: ReturnType<typeof parseDateSpec>;
      let afterMonths = 0;
      let beforeMonths = 0;
      const operands: string[] = [];

      for (let i = 0; i < rawArgs.length; i++) {
        const arg = rawArgs[i]!;
        if (arg === "--") {
          operands.push(...rawArgs.slice(i + 1));
          break;
        }
        if (arg === "--help") {
          await writeText(context.stdout, HELP_TEXT);
          return { exitCode: 0 };
        }
        if (arg === "--version") {
          await writeText(context.stdout, VERSION_TEXT);
          return { exitCode: 0 };
        }
        if (arg === "--one" || arg === "-1") {
          spanMonths = 1;
          spanAround = false;
        } else if (arg === "--three" || arg === "-3") {
          spanMonths = 3;
          spanAround = true;
        } else if (arg === "-Y" || arg === "--twelve") {
          spanMonths = 12;
        } else if (arg === "-c" || arg === "--columns" || arg.startsWith("--columns=")) {
          const value = arg.startsWith("--columns=") ? arg.slice(10) : rawArgs[++i];
          columns = parseColumnCount(value);
          if (columns === undefined) {
            await writeText(context.stderr, `cal: invalid column count '${value ?? ""}'\n`);
            return { exitCode: 1 };
          }
        } else if (arg === "--sunday" || arg === "-s") {
          firstWeekday = 0;
        } else if (arg === "--monday" || arg === "-M" || (arg === "-m" && !isNcalDefault)) {
          firstWeekday = 1;
        } else if (arg === "-b" || arg === "-C") {
          verticalLayout = false;
        } else if (arg === "-N" || arg === "-v" || arg === "--vertical") {
          verticalLayout = true;
        } else if (arg === "--julian" || arg === "-j") {
          julian = true;
        } else if (arg === "--year" || arg === "-y") {
          wholeYear = true;
        } else if (arg === "--span" || arg === "-S") {
          if (isNcalDefault && verticalLayout) {
            firstWeekday = 0;
          } else {
            spanAround = true;
          }
        } else if (arg === "--no-highlight" || arg === "-h") {
          // Accepted
        } else if (arg === "--week" || arg.startsWith("--week=") || arg === "-w") {
          showWeeks = true;
        } else if ((arg === "-m" && isNcalDefault) || arg === "--month" || arg.startsWith("--month=")) {
          const val = arg.startsWith("--month=") ? arg.slice(8) : rawArgs[++i];
          if (!val) {
            await writeText(context.stderr, "cal: option requires an argument -- 'm'\n");
            return { exitCode: 1 };
          }
          const m = parseMonthOption(val, locale, isNcalDefault);
          if (m === undefined) {
            await writeText(context.stderr, `cal: '${val}' is neither a month number (1..12) nor a name\n`);
            return { exitCode: 1 };
          }
          explicitMonth = m;
        } else if (arg === "-n" || arg === "--months" || arg.startsWith("--months=")) {
          const val = arg.startsWith("--months=") ? arg.slice(9) : rawArgs[++i];
          const n = Number(val);
          if (!val || !Number.isSafeInteger(n) || n < 1 || n > lim.maxMonths) {
            await writeText(context.stderr, `cal: invalid month count '${val ?? ""}'\n`);
            return { exitCode: 1 };
          }
          spanMonths = n;
          explicitMonthCount = true;
        } else if (arg === "-d" || arg === "--date" || arg.startsWith("--date=")) {
          const val = arg.startsWith("--date=") ? arg.slice(7) : rawArgs[++i];
          const ds = val ? parseDateSpec(val) : undefined;
          if (!ds) {
            await writeText(context.stderr, `cal: invalid date '${val ?? ""}'\n`);
            return { exitCode: 1 };
          }
          explicitDate = ds;
        } else if (arg === "-A" || arg === "-B") {
          const val = rawArgs[++i];
          const count = Number(val);
          if (!val || !Number.isSafeInteger(count) || count < 0) {
            await writeText(context.stderr, `cal: invalid month count '${val ?? ""}'\n`);
            return { exitCode: 1 };
          }
          if (arg === "-A") afterMonths = count;
          else beforeMonths = count;
        } else if (arg.startsWith("-") && arg.length > 1) {
          for (let j = 1; j < arg.length; j++) {
            const ch = arg[j]!;
            if (ch === "1") { spanMonths = 1; spanAround = false; }
            else if (ch === "3") { spanMonths = 3; spanAround = true; }
            else if (ch === "Y") spanMonths = 12;
            else if (ch === "c") {
              const value = arg.slice(j + 1) || rawArgs[++i];
              columns = parseColumnCount(value);
              if (columns === undefined) {
                await writeText(context.stderr, `cal: invalid column count '${value ?? ""}'\n`);
                return { exitCode: 1 };
              }
              break;
            }
            else if (ch === "s") firstWeekday = 0;
            else if (ch === "M" || (ch === "m" && !isNcalDefault)) firstWeekday = 1;
            else if (ch === "b" || ch === "C") { verticalLayout = false; }
            else if (ch === "N" || ch === "v") { verticalLayout = true; }
            else if (ch === "j") julian = true;
            else if (ch === "y") wholeYear = true;
            else if (ch === "S") {
              if (isNcalDefault && verticalLayout) firstWeekday = 0;
              else spanAround = true;
            }
            else if (ch === "h") { /* ignore */ }
            else if (ch === "w") { showWeeks = true; }
            else if (ch === "m" && isNcalDefault) {
              const rest = arg.slice(j + 1) || rawArgs[++i];
              if (!rest) {
                await writeText(context.stderr, "cal: option requires an argument -- 'm'\n");
                return { exitCode: 1 };
              }
              const m = parseMonthOption(rest, locale, isNcalDefault);
              if (m === undefined) {
                await writeText(context.stderr, `cal: '${rest}' is neither a month number (1..12) nor a name\n`);
                return { exitCode: 1 };
              }
              explicitMonth = m;
              break;
            } else if (ch === "n") {
              const rest = arg.slice(j + 1) || rawArgs[++i];
              const n = Number(rest);
              if (!rest || !Number.isSafeInteger(n) || n < 1 || n > lim.maxMonths) {
                await writeText(context.stderr, `cal: invalid month count '${rest ?? ""}'\n`);
                return { exitCode: 1 };
              }
              spanMonths = n;
              explicitMonthCount = true;
              break;
            } else if (ch === "A" || ch === "B") {
              const rest = arg.slice(j + 1) || rawArgs[++i];
              const count = Number(rest);
              if (!rest || !Number.isSafeInteger(count) || count < 0) {
                await writeText(context.stderr, `cal: invalid month count '${rest ?? ""}'\n`);
                return { exitCode: 1 };
              }
              if (ch === "A") afterMonths = count;
              else beforeMonths = count;
              break;
            } else if (ch === "d") {
              const rest = arg.slice(j + 1) || rawArgs[++i];
              const ds = rest ? parseDateSpec(rest) : undefined;
              if (!ds) {
                await writeText(context.stderr, `cal: invalid date '${rest ?? ""}'\n`);
                return { exitCode: 1 };
              }
              explicitDate = ds;
              break;
            } else {
              await writeText(context.stderr, `cal: invalid option -- '${ch}'\n`);
              return { exitCode: 1 };
            }
          }
        } else {
          operands.push(arg);
        }
      }

      if (wholeYear && explicitMonthCount) {
        await writeText(context.stderr, "cal: options --year and --months are mutually exclusive\n");
        return { exitCode: 1 };
      }

      if (afterMonths > 0 || beforeMonths > 0) {
        spanMonths = beforeMonths + 1 + afterMonths;
      }

      const epoch = context.env.SOURCE_DATE_EPOCH;
      const now = options.clock ? options.clock() : epoch !== undefined ? new Date(Number(epoch) * 1000) : new Date();
      let current;
      let zone: TimeZone;
      try {
        zone = new TimeZone(context.env.TZ ?? "UTC");
        current = zone.fields(BigInt(now.getTime()) * 1000000n);
      } catch (error) {
        await writeText(context.stderr, `cal: ${error instanceof Error ? error.message : String(error)}\n`);
        return { exitCode: 1 };
      }
      let year = explicitDate?.year ?? current.year;
      let month = explicitDate?.month ?? current.month;
      if (explicitMonth) {
        if (explicitMonth.direction === "f" && explicitMonth.month <= month) year++;
        if (explicitMonth.direction === "p" && explicitMonth.month >= month) year--;
        month = explicitMonth.month;
      }

      if (operands.length === 1 && !/^\d+$/.test(operands[0]!)) {
        try {
          ({ year, month } = parseCalendarOperand(operands[0]!, locale, zone, now));
        } catch {
          await writeText(context.stderr, `cal: invalid date '${operands[0]}'\n`);
          return { exitCode: 1 };
        }
      } else if (operands.length === 1) {
        const y = Number(operands[0]);
        if (!/^\d+$/.test(operands[0]!) || y < 1 || y > 9999) {
          await writeText(context.stderr, `cal: not a valid year ${operands[0]}\n`);
          return { exitCode: 1 };
        }
        year = y;
        if (explicitMonth === undefined && explicitDate === undefined) {
          wholeYear = true;
        }
      } else if (operands.length === 2) {
        const m = parseMonthSpec(operands[0]!, locale);
        if (m === undefined) {
          await writeText(context.stderr, `cal: '${operands[0]}' is neither a month number (1..12) nor a name\n`);
          return { exitCode: 1 };
        }
        const y = Number(operands[1]);
        if (!/^\d+$/.test(operands[1]!) || y < 1 || y > 9999) {
          await writeText(context.stderr, `cal: not a valid year ${operands[1]}\n`);
          return { exitCode: 1 };
        }
        month = m;
        year = y;
      } else if (operands.length === 3) {
        const m = parseMonthSpec(operands[1]!, locale);
        const y = Number(operands[2]);
        if (m === undefined || !/^\d+$/.test(operands[2]!) || y < 1 || y > 9999 || !isValidDay(operands[0]!, y, m, reform)) {
          await writeText(context.stderr, "cal: invalid date arguments\n");
          return { exitCode: 1 };
        }
        month = m;
        year = y;
      } else if (operands.length > 3) {
        await writeText(context.stderr, "cal: too many arguments\n");
        return { exitCode: 1 };
      }

      const count = wholeYear ? 12 : spanMonths;
      if (!Number.isSafeInteger(count) || count > lim.maxMonths) {
        await writeText(context.stderr, "cal: month count exceeds size limit\n");
        return { exitCode: 1 };
      }

      const first = firstCalendarMonth(year, month, count, wholeYear, beforeMonths, spanAround);
      if (first === undefined) {
        await writeText(context.stderr, "cal: calendar span exceeds year range 1..9999\n");
        return { exitCode: 1 };
      }

      const gridWidth = julian ? 27 : 20;
      const perRow = Math.min(count, columns ?? (julian ? 2 : 3));

      if (verticalLayout) {
        const grids = [];
        for (let index = 0; index < count; index++) {
          await yieldTurn(context.signal);
          const total = first + index;
          grids.push(renderVerticalNcalMonth(Math.floor(total / 12), ((total % 12) + 12) % 12 + 1, {
            reform, firstWeekday, locale, julian, includeYearInHeader: !wholeYear, showWeeks,
          }));
        }
        const verticalPerRow = Math.min(count, columns ?? (wholeYear ? (julian ? 3 : 4) : perRow));
        const lines: string[] = wholeYear ? [centerText(String(year), (julian ? 24 : 18) * verticalPerRow)] : [];
        for (let start = 0; start < grids.length; start += verticalPerRow) {
          await yieldTurn(context.signal);
          const group = grids.slice(start, start + verticalPerRow);
          for (let line = 0; line < group[0]!.length; line++) {
            lines.push(group.map((grid, index) => {
              return index === 0 ? grid[line]! : grid[line]!.slice(line === 0 ? 4 : 2);
            }).join(""));
          }
          if (start + verticalPerRow < grids.length) lines.push("");
        }
        // Preserve the established single-month spacing.
        await writeText(context.stdout, `${(count === 1 && !wholeYear ? grids[0]! : lines).join("\n")}\n`);
        return { exitCode: 0 };
      }

      if (wholeYear) {
        const lines: string[] = [columns === undefined ? `${" ".repeat(28)}${year}` : centerText(String(year), (gridWidth + 2) * perRow - 2)];
        for (let startM = 1; startM <= 12; startM += perRow) {
          await yieldTurn(context.signal);
          const rowMonths = [];
          for (let k = 0; k < perRow && startM + k <= 12; k++) {
            rowMonths.push(renderMonthGrid(year, startM + k, { reform, firstWeekday, locale, julian, includeYearInHeader: false }));
          }
          lines.push(rowMonths.map(g => g.header.padEnd(gridWidth, " ")).join("  ") + "  ");
          lines.push(rowMonths.map(g => g.dayHeader.padEnd(gridWidth, " ")).join("  ") + "  ");
          for (let w = 0; w < 6; w++) {
            lines.push(rowMonths.map(g => g.weeks[w]!).join("  ") + "  ");
          }
          if (startM + perRow <= 12) lines.push("");
        }
        await writeText(context.stdout, `${lines.join("\n")}\n`);
        return { exitCode: 0 };
      }

      const startYear = Math.floor(first / 12);
      const startMonth = first % 12 + 1;

      if (spanMonths === 1) {
        const g = renderMonthGrid(startYear, startMonth, { reform, firstWeekday, locale, julian, includeYearInHeader: true });
        const lines = [
          g.header.padEnd(gridWidth, " ") + "  ",
          g.dayHeader.padEnd(gridWidth, " ") + "  ",
          ...g.weeks.map(w => w.padEnd(gridWidth, " ") + "  "),
        ];
        await writeText(context.stdout, `${lines.join("\n")}\n`);
        return { exitCode: 0 };
      }

      const grids = [];
      let curY = startYear;
      let curM = startMonth;
      for (let idx = 0; idx < spanMonths; idx++) {
        await yieldTurn(context.signal);
        grids.push(renderMonthGrid(curY, curM, { reform, firstWeekday, locale, julian, includeYearInHeader: true }));
        curM++;
        if (curM > 12) {
          curM = 1;
          curY++;
        }
      }

      const lines: string[] = [];
      for (let r = 0; r < grids.length; r += perRow) {
        await yieldTurn(context.signal);
        const slice = grids.slice(r, r + perRow);
        lines.push(slice.map(g => g.header.padEnd(gridWidth, " ")).join("  ") + "  ");
        lines.push(slice.map(g => g.dayHeader.padEnd(gridWidth, " ")).join("  ") + "  ");
        for (let w = 0; w < 6; w++) {
          lines.push(slice.map(g => g.weeks[w]!).join("  ") + "  ");
        }
        if (r + perRow < grids.length) lines.push("");
      }

      await writeText(context.stdout, `${lines.join("\n")}\n`);
      return { exitCode: 0 };
    },
  };
}

export function createNcalCommand(options: CalCommandsOptions = {}): CommandDefinition {
  const base = createCalCommand(options);
  return {
    ...base,
    name: "ncal"
  };
}

export function createCalCommands(options: CalCommandsOptions = {}): readonly CommandDefinition[] {
  return Object.freeze([createCalCommand(options), createNcalCommand(options)]);
}

export function calCommands(options: CalCommandsOptions = {}): VirtualShellPlugin {
  const commands = createCalCommands(options);
  return {
    name: "cal-commands",
    setup(host) {
      if (!options.replace) {
        for (const command of commands) {
          if (host.commands.has(command.name)) {
            throw new Error(`Command already registered: ${command.name}`);
          }
        }
      }
      for (const command of commands) {
        host.commands.register(command, { replace: options.replace ?? false });
      }
    },
  };
}

export function evalSyncCal(
  cmdName: "cal" | "ncal",
  rawArgs: readonly string[],
  sourceDateEpoch?: string,
  env: Readonly<Record<string, string | undefined>> = {}
): string | undefined {
  const history = historicalOptions(cmdName, rawArgs);
  if (history.error) return undefined;
  if (history.table !== undefined) return history.table;
  rawArgs = history.args;
  const reform = history.reform;
  const isNcalDefault = cmdName === "ncal";
  let verticalLayout = isNcalDefault;
  const locale = calendarLocale(env);
  let firstWeekday = locale.firstWeekday;
  let julian = false;
  let wholeYear = false;
  let spanMonths = 1;
  let explicitMonthCount = false;
  let columns: number | undefined;
  let spanAround = false;
  let showWeeks = false;
  let explicitMonth: ReturnType<typeof parseMonthOption>;
  let explicitDate: ReturnType<typeof parseDateSpec>;
  let afterMonths = 0;
  let beforeMonths = 0;
  const operands: string[] = [];

  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i]!;
    if (arg === "--") {
      operands.push(...rawArgs.slice(i + 1));
      break;
    }
    if (arg === "--help" || arg === "--version") return undefined;
    if (arg === "--one" || arg === "-1") { spanMonths = 1; spanAround = false; }
    else if (arg === "--three" || arg === "-3") { spanMonths = 3; spanAround = true; }
    else if (arg === "-Y" || arg === "--twelve") { spanMonths = 12; }
    else if (arg === "-c" || arg === "--columns" || arg.startsWith("--columns=")) {
      columns = parseColumnCount(arg.startsWith("--columns=") ? arg.slice(10) : rawArgs[++i]);
      if (columns === undefined) return undefined;
    }
    else if (arg === "--sunday" || arg === "-s") { firstWeekday = 0; }
    else if (arg === "--monday" || arg === "-M" || (arg === "-m" && !isNcalDefault)) { firstWeekday = 1; }
    else if (arg === "-b" || arg === "-C") { verticalLayout = false; }
    else if (arg === "-N" || arg === "-v" || arg === "--vertical") { verticalLayout = true; }
    else if (arg === "--julian" || arg === "-j") { julian = true; }
    else if (arg === "--year" || arg === "-y") { wholeYear = true; }
    else if (arg === "--span" || arg === "-S") {
      if (isNcalDefault && verticalLayout) firstWeekday = 0;
      else spanAround = true;
    }
    else if (arg === "--no-highlight" || arg === "-h") { /* ignore */ }
    else if (arg === "--week" || arg.startsWith("--week=") || arg === "-w") { showWeeks = true; }
    else if ((arg === "-m" && isNcalDefault) || arg === "--month" || arg.startsWith("--month=")) {
      const val = arg.startsWith("--month=") ? arg.slice(8) : rawArgs[++i];
      if (!val) return undefined;
      const m = parseMonthOption(val, locale, isNcalDefault);
      if (m === undefined) return undefined;
      explicitMonth = m;
    } else if (arg === "-n" || arg === "--months" || arg.startsWith("--months=")) {
      const val = arg.startsWith("--months=") ? arg.slice(9) : rawArgs[++i];
      const n = Number(val);
      if (!val || !Number.isSafeInteger(n) || n < 1 || n > 24) return undefined;
      spanMonths = n;
      explicitMonthCount = true;
    } else if (arg === "-d" || arg === "--date" || arg.startsWith("--date=")) {
      const val = arg.startsWith("--date=") ? arg.slice(7) : rawArgs[++i];
      const ds = val ? parseDateSpec(val) : undefined;
      if (!ds) return undefined;
      explicitDate = ds;
    } else if (arg === "-A" || arg === "-B") {
      const val = rawArgs[++i];
      const count = Number(val);
      if (!val || !Number.isSafeInteger(count) || count < 0 || count > 24) return undefined;
      if (arg === "-A") afterMonths = count;
      else beforeMonths = count;
    } else if (arg.startsWith("-") && arg.length > 1) {
      for (let j = 1; j < arg.length; j++) {
        const ch = arg[j]!;
        if (ch === "1") { spanMonths = 1; spanAround = false; }
        else if (ch === "3") { spanMonths = 3; spanAround = true; }
        else if (ch === "Y") spanMonths = 12;
        else if (ch === "c") {
          columns = parseColumnCount(arg.slice(j + 1) || rawArgs[++i]);
          if (columns === undefined) return undefined;
          break;
        }
        else if (ch === "s") firstWeekday = 0;
        else if (ch === "M" || (ch === "m" && !isNcalDefault)) firstWeekday = 1;
        else if (ch === "b" || ch === "C") { verticalLayout = false; }
        else if (ch === "N" || ch === "v") { verticalLayout = true; }
        else if (ch === "j") julian = true;
        else if (ch === "y") wholeYear = true;
        else if (ch === "S") {
          if (isNcalDefault && verticalLayout) firstWeekday = 0;
          else spanAround = true;
        }
        else if (ch === "h") { /* ignore */ }
        else if (ch === "w") { showWeeks = true; }
        else if (ch === "m" && isNcalDefault) {
          const rest = arg.slice(j + 1) || rawArgs[++i];
          if (!rest) return undefined;
          const m = parseMonthOption(rest, locale, isNcalDefault);
          if (m === undefined) return undefined;
          explicitMonth = m;
          break;
        } else if (ch === "n") {
          const rest = arg.slice(j + 1) || rawArgs[++i];
          const n = Number(rest);
          if (!rest || !Number.isSafeInteger(n) || n < 1 || n > 24) return undefined;
          spanMonths = n;
          explicitMonthCount = true;
          break;
        } else if (ch === "A" || ch === "B") {
          const rest = arg.slice(j + 1) || rawArgs[++i];
          const count = Number(rest);
          if (!rest || !Number.isSafeInteger(count) || count < 0 || count > 24) return undefined;
          if (ch === "A") afterMonths = count;
          else beforeMonths = count;
          break;
        } else if (ch === "d") {
          const rest = arg.slice(j + 1) || rawArgs[++i];
          const ds = rest ? parseDateSpec(rest) : undefined;
          if (!ds) return undefined;
          explicitDate = ds;
          break;
        } else return undefined;
      }
    } else {
      operands.push(arg);
    }
  }

  if (wholeYear && explicitMonthCount) return undefined;
  if (afterMonths > 0 || beforeMonths > 0) spanMonths = beforeMonths + 1 + afterMonths;
  const epoch = sourceDateEpoch ?? env.SOURCE_DATE_EPOCH;
  const now = epoch !== undefined ? new Date(Number(epoch) * 1000) : new Date();
  let current;
  let zone: TimeZone;
  try {
    zone = new TimeZone(env.TZ ?? "UTC");
    current = zone.fields(BigInt(now.getTime()) * 1000000n);
  } catch { return undefined; }
  let year = explicitDate?.year ?? current.year;
  let month = explicitDate?.month ?? current.month;
  if (explicitMonth) {
    if (explicitMonth.direction === "f" && explicitMonth.month <= month) year++;
    if (explicitMonth.direction === "p" && explicitMonth.month >= month) year--;
    month = explicitMonth.month;
  }

  if (operands.length === 1 && !/^\d+$/.test(operands[0]!)) {
    try {
      ({ year, month } = parseCalendarOperand(operands[0]!, locale, zone, now));
    } catch { return undefined; }
  } else if (operands.length === 1) {
    const y = Number(operands[0]);
    if (!/^\d+$/.test(operands[0]!) || y < 1 || y > 9999) return undefined;
    year = y;
    if (explicitMonth === undefined && explicitDate === undefined) wholeYear = true;
  } else if (operands.length === 2) {
    const m = parseMonthSpec(operands[0]!, locale);
    const y = Number(operands[1]);
    if (m === undefined || !/^\d+$/.test(operands[1]!) || y < 1 || y > 9999) return undefined;
    month = m;
    year = y;
  } else if (operands.length === 3) {
    const m = parseMonthSpec(operands[1]!, locale);
    const y = Number(operands[2]);
    if (m === undefined || !/^\d+$/.test(operands[2]!) || y < 1 || y > 9999 || !isValidDay(operands[0]!, y, m, reform)) return undefined;
    month = m;
    year = y;
  } else if (operands.length > 3) {
    return undefined;
  }

  const count = wholeYear ? 12 : spanMonths;
  if (!Number.isSafeInteger(count) || count > 24) return undefined;
  const first = firstCalendarMonth(year, month, count, wholeYear, beforeMonths, spanAround);
  if (first === undefined) return undefined;
  const gridWidth = julian ? 27 : 20;
  const perRow = Math.min(count, columns ?? (julian ? 2 : 3));

  if (verticalLayout) {
    const grids: string[][] = [];
    for (let idx = 0; idx < count; idx++) {
      const total = first + idx;
      grids.push(renderVerticalNcalMonth(Math.floor(total / 12), ((total % 12) + 12) % 12 + 1, {
        reform, firstWeekday, locale, julian, includeYearInHeader: !wholeYear, showWeeks,
      }));
    }
    const verticalPerRow = Math.min(count, columns ?? (wholeYear ? (julian ? 3 : 4) : perRow));
    const lines: string[] = wholeYear ? [centerText(String(year), (julian ? 24 : 18) * verticalPerRow)] : [];
    for (let start = 0; start < grids.length; start += verticalPerRow) {
      const group = grids.slice(start, start + verticalPerRow);
      for (let line = 0; line < group[0]!.length; line++) {
        lines.push(group.map((grid, index) => {
          return index === 0 ? grid[line]! : grid[line]!.slice(line === 0 ? 4 : 2);
        }).join(""));
      }
      if (start + verticalPerRow < grids.length) lines.push("");
    }
    return (count === 1 && !wholeYear ? grids[0]! : lines).join("\n");
  }

  if (wholeYear) {
    const lines: string[] = [columns === undefined ? `${" ".repeat(28)}${year}` : centerText(String(year), (gridWidth + 2) * perRow - 2)];
    for (let startM = 1; startM <= 12; startM += perRow) {
      const rowMonths = [];
      for (let k = 0; k < perRow && startM + k <= 12; k++) {
        rowMonths.push(renderMonthGrid(year, startM + k, { reform, firstWeekday, locale, julian, includeYearInHeader: false }));
      }
      lines.push(rowMonths.map(g => g.header.padEnd(gridWidth, " ")).join("  ") + "  ");
      lines.push(rowMonths.map(g => g.dayHeader.padEnd(gridWidth, " ")).join("  ") + "  ");
      for (let w = 0; w < 6; w++) {
        lines.push(rowMonths.map(g => g.weeks[w]!).join("  ") + "  ");
      }
      if (startM + perRow <= 12) lines.push("");
    }
    return lines.join("\n");
  }

  const startYear = Math.floor(first / 12);
  const startMonth = first % 12 + 1;

  if (spanMonths === 1) {
    const g = renderMonthGrid(startYear, startMonth, { reform, firstWeekday, locale, julian, includeYearInHeader: true });
    return [
      g.header.padEnd(gridWidth, " ") + "  ",
      g.dayHeader.padEnd(gridWidth, " ") + "  ",
      ...g.weeks.map(w => w.padEnd(gridWidth, " ") + "  "),
    ].join("\n");
  }

  const grids = [];
  let curY = startYear;
  let curM = startMonth;
  for (let idx = 0; idx < spanMonths; idx++) {
    grids.push(renderMonthGrid(curY, curM, { reform, firstWeekday, locale, julian, includeYearInHeader: true }));
    curM++;
    if (curM > 12) { curM = 1; curY++; }
  }
  const lines: string[] = [];
  for (let r = 0; r < grids.length; r += perRow) {
    const slice = grids.slice(r, r + perRow);
    lines.push(slice.map(g => g.header.padEnd(gridWidth, " ")).join("  ") + "  ");
    lines.push(slice.map(g => g.dayHeader.padEnd(gridWidth, " ")).join("  ") + "  ");
    for (let w = 0; w < 6; w++) {
      lines.push(slice.map(g => g.weeks[w]!).join("  ") + "  ");
    }
    if (r + perRow < grids.length) lines.push("");
  }
  return lines.join("\n");
}
