import { calendarDay, calendarDays, easterDate, historicalOptions } from "./calendar.js";
import { parseDate, TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { calendarLocale } from "./locale.js";
import { yieldTurn } from "safe-bash-contracts/yield";
import {
  commandRuntimeIdentity,
  writeBytes,
  type CommandContext,
  type CommandDefinition,
  type CommandResult,
  type VirtualShellPlugin,
} from "safe-bash-contracts";

const encoder = new TextEncoder();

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
 -e                    show Western Easter (ncal)
 -o                    show Orthodox Easter (ncal; -J for Julian dates)
 -H <yyyy-mm-dd>       select the date to highlight
     --color[=<when>]  auto (virtual terminal), always, or never
 -h, --no-highlight    turn off date highlighting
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

function parseMonthCount(value: string | undefined): number | undefined {
  if (!value) return undefined;
  let index = 0;
  // Match base-10 strtol: leading ASCII whitespace and a plus sign are allowed.
  while (index < value.length) {
    const code = value.charCodeAt(index);
    if (code !== 32 && (code < 9 || code > 13)) break;
    index++;
  }
  if (value[index] === "+") index++;
  if (index === value.length) return undefined;
  let count = 0;
  for (; index < value.length; index++) {
    const digit = value.charCodeAt(index) - 48;
    if (digit < 0 || digit > 9) return undefined;
    count = count * 10 + digit;
    if (!Number.isSafeInteger(count)) return undefined;
  }
  return count;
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

function parseHighlightDate(spec: string, reform: number): number | undefined {
  const parts = spec.split("-");
  if (parts.length !== 3 || parts[0]!.length !== 4 || parts[1]!.length !== 2 || parts[2]!.length !== 2
    || parts.some(part => [...part].some(char => char < "0" || char > "9"))) return undefined;
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (year < 1 || month < 1 || month > 12) return undefined;
  return calendarDay(year, month, day, reform);
}

function firstCalendarMonth(
  year: number, month: number, count: number, wholeYear: boolean,
  beforeMonths: number, spanAround: boolean,
): number | undefined {
  const offset = wholeYear ? 0 : beforeMonths || (spanAround ? Math.floor(count / 2) : 0);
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

function firstWeekDay(year: number, reform: number, iso: boolean): number {
  const january = calendarDay(year, 1, iso ? 4 : 1, reform)!;
  return january - (january + (iso ? 0 : 1)) % 7;
}

function calWeekNumber(year: number, date: number, reform: number, iso: boolean): number {
  let first = firstWeekDay(year, reform, iso);
  if (iso && date < first) first = firstWeekDay(year - 1, reform, iso);
  if (iso && date >= firstWeekDay(year + 1, reform, iso)) return 1;
  return Math.floor((date - first) / 7) + 1;
}

function centerText(text: string, width: number): string {
  const padTotal = Math.max(0, width - text.length);
  const left = Math.floor(padTotal / 2);
  return " ".repeat(left) + text;
}

function renderMonthGrid(
  year: number,
  month: number,
  options: { highlight: number | undefined; reform: number; firstWeekday: number; locale: ReturnType<typeof calendarLocale>; julian: boolean; includeYearInHeader: boolean; showWeeks: boolean; selectedWeek: number | undefined }
): { header: string; dayHeader: string; weeks: string[] } {
  const cellWidth = options.julian ? 3 : 2;
  const gridWidth = cellWidth * 7 + 6 + (options.showWeeks ? 3 : 0);
  const title = options.includeYearInHeader ? `${options.locale.months[month - 1]} ${year}` : options.locale.months[month - 1]!;
  const header = centerText(title, gridWidth);
  const orderedDays = [...options.locale.weekdays.slice(options.firstWeekday), ...options.locale.weekdays.slice(0, options.firstWeekday)];
  const dayHeader = (options.showWeeks ? "   " : "") + orderedDays.map((d) => d.padStart(cellWidth, " ")).join(" ");

  const days = calendarDays(year, month, options.reform);
  const firstDow = (calendarDay(year, month, days[0]!, options.reform)! + 1) % 7;
  const startCol = (firstDow - options.firstWeekday + 7) % 7;

  const weeks: string[] = [];
  let row: string[] = Array.from({ length: startCol }, () => " ".repeat(cellWidth));

  for (const d of days) {
    const val = options.julian ? dayOfYear(year, month, d, options.reform) : d;
    const cell = String(val).padStart(cellWidth, " ");
    row.push(calendarDay(year, month, d, options.reform) === options.highlight ? `\u001b[7m${cell}\u001b[0m` : cell);
    if (row.length === 7) {
      weeks.push(row.join(" "));
      row = [];
    }
  }
  if (row.length > 0) {
    while (row.length < 7) row.push(" ".repeat(cellWidth));
    weeks.push(row.join(" "));
  }
  if (options.showWeeks) {
    for (let index = 0; index < weeks.length; index++) {
      const day = days[Math.max(0, index * 7 - startCol)]!;
      const week = calWeekNumber(year, calendarDay(year, month, day, options.reform)!, options.reform, options.firstWeekday === 1);
      const cell = String(week).padStart(2, " ");
      weeks[index] = (week === options.selectedWeek ? `\u001b[7m${cell}\u001b[0m` : cell) + " " + weeks[index];
    }
  }
  while (weeks.length < 6) {
    weeks.push(" ".repeat(gridWidth));
  }

  return { header, dayHeader, weeks };
}

function renderVerticalNcalMonth(
  year: number,
  month: number,
  options: { highlight: number | undefined; reform: number; firstWeekday: number; locale: ReturnType<typeof calendarLocale>; julian: boolean; includeYearInHeader: boolean; showWeeks: boolean; ncalMode: boolean; selectedWeek: number | undefined }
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
        const cell = String(val).padStart(cellWidth, " ");
        line += " " + (calendarDay(year, month, d, options.reform) === options.highlight ? `\u001b[7m${cell}\u001b[0m` : cell);
      }
    }
    lines.push(line);
  }

  if (options.showWeeks) {
    let weekLine = "  ";
    for (let c = 0; c < 6; c++) {
      const colDays: number[] = []; for (const x of cols[c]!) { if (x !== undefined) colDays.push(x); }
      // BSD ncal labels only columns beginning after the last Julian day.
      const firstDay = calendarDay(year, month, days[0]!, options.reform)! - startRow + c * 7;
      if (colDays.length === 0 || (options.ncalMode && firstDay <= options.reform)) {
        weekLine += " ".repeat(cellWidth + 1);
      } else {
        const wn = options.ncalMode
          ? isoWeekNumber(year, month, colDays[colDays.length - 1]!)
          : calWeekNumber(year, calendarDay(year, month, colDays[0]!, options.reform)!, options.reform, options.firstWeekday === 1);
        const cell = String(wn).padStart(cellWidth, " ");
        weekLine += " " + (wn === options.selectedWeek ? `\u001b[7m${cell}\u001b[0m` : cell);
      }
    }
    lines.push(weekLine);
  }

  return lines;
}

function* calendarOutput(
  context: Pick<CommandContext, "command" | "shellPredicates" | "memoryBudget"> & { args: readonly string[]; env: Readonly<Record<string, string | undefined>> },
  lim: CalLimits,
  clock?: () => Date,
): Generator<string | void, { stdout: string } | { stderr: string }> {
  let rawArgs = context.args;
  if (lim.maxArgumentBytes !== Infinity) {
    let remaining = lim.maxArgumentBytes;
    for (const arg of rawArgs) {
      for (let index = 0; index < arg.length; index++) {
        const point = arg.codePointAt(index)!;
        // Unpaired surrogates encode as the three-byte replacement character.
        remaining -= point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
        if (remaining < 0) return { stderr: "cal: argument list too long\n" };
        if (point >= 0x10000) index++;
      }
    }
  }

  const history = historicalOptions(context.command === "ncal" ? "ncal" : "cal", rawArgs);
  if (history.error) {
    return { stderr: `cal: ${history.error}\n` };
  }
  if (history.table !== undefined) {
    return { stdout: history.table + "\n" };
  }
  rawArgs = history.args;
  const reform = history.reform;
  const isNcalDefault = context.command === "ncal";
  let verticalLayout = isNcalDefault;
  let ncalMode = isNcalDefault;
  let easter = false;
  let orthodox = false;
  let threeMonths = false;
  let noHighlight = false;
  let color = "auto";
  let highlight: number | undefined;
  const locale = calendarLocale(context.env);
  let firstWeekday = locale.firstWeekday;
  let julian = false;
  let wholeYear = false;
  let spanMonths: number | undefined;
  let explicitMonthCount = false;
  let columns: number | undefined;
  let spanAround = false;
  let showWeeks = false;
  let weekValue: string | undefined;
  let explicitMonth: ReturnType<typeof parseMonthOption>;
  let explicitDate: ReturnType<typeof parseDateSpec>;
  let afterMonths: number | undefined;
  let beforeMonths: number | undefined;
  const operands: string[] = [];

  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i]!;
    if (arg === "--") {
      operands.push(...rawArgs.slice(i + 1));
      break;
    }
    if (arg === "--help") {
      return { stdout: HELP_TEXT };
    }
    if (arg === "--version") {
      return { stdout: VERSION_TEXT };
    }
    if (arg === "--one" || arg === "-1") {
      spanMonths = 1;
      spanAround = false;
    } else if (arg === "--three" || arg === "-3") {
      spanMonths = 3;
      spanAround = true;
      threeMonths = true;
    } else if (arg === "-Y" || arg === "--twelve") {
      spanMonths = 12;
    } else if (arg === "-c" || arg === "--columns" || arg.startsWith("--columns=")) {
      const value = arg.startsWith("--columns=") ? arg.slice(10) : rawArgs[++i];
      columns = parseColumnCount(value);
      if (columns === undefined) {
        return { stderr: `cal: invalid column count '${value ?? ""}'\n` };
      }
    } else if (arg === "--sunday" || arg === "-s") {
      firstWeekday = 0;
    } else if (arg === "--monday" || arg === "-M" || (arg === "-m" && !isNcalDefault)) {
      firstWeekday = 1;
    } else if (arg === "-b" || arg === "-C") {
      verticalLayout = false;
      if (arg === "-C") ncalMode = false;
    } else if (arg === "-N" || arg === "-v" || arg === "--vertical") {
      verticalLayout = true;
      if (arg === "-N") ncalMode = true;
    } else if (arg === "--julian" || arg === "-j") {
      julian = true;
    } else if (arg === "--year" || arg === "-y") {
      wholeYear = true;
    } else if (arg === "--span" || arg === "-S") {
      if (arg === "-S" && isNcalDefault && verticalLayout) {
        firstWeekday = 0;
      } else {
        spanAround = true;
      }
    } else if (arg === "--no-highlight" || arg === "-h") {
      noHighlight = true;
    } else if (arg === "--color" || arg.startsWith("--color=")) {
      color = arg === "--color" ? "auto" : arg.slice(8);
      if (!["auto", "always", "never"].includes(color)) return { stderr: `cal: invalid color mode '${color}'\n` };
    } else if (arg === "--week" || arg.startsWith("--week=") || arg === "-w") {
      showWeeks = true;
      if (arg.startsWith("--week=")) weekValue = arg.slice(7);
    } else if ((arg === "-m" && isNcalDefault) || arg === "--month" || arg.startsWith("--month=")) {
      const val = arg.startsWith("--month=") ? arg.slice(8) : rawArgs[++i];
      if (!val) {
        return { stderr: "cal: option requires an argument -- 'm'\n" };
      }
      const m = parseMonthOption(val, locale, isNcalDefault);
      if (m === undefined) {
        return { stderr: `cal: '${val}' is neither a month number (1..12) nor a name\n` };
      }
      if (ncalMode && explicitMonth !== undefined) return { stderr: "cal: duplicate month selection\n" };
      explicitMonth = m;
    } else if (arg === "-n" || arg === "--months" || arg.startsWith("--months=")) {
      const val = arg.startsWith("--months=") ? arg.slice(9) : rawArgs[++i];
      const n = parseMonthCount(val);
      if (n === undefined || n < 1 || n > lim.maxMonths) {
        return { stderr: `cal: invalid month count '${val ?? ""}'\n` };
      }
      spanMonths = n;
      explicitMonthCount = true;
    } else if (arg === "-d" || arg === "--date" || arg.startsWith("--date=")) {
      const val = arg.startsWith("--date=") ? arg.slice(7) : rawArgs[++i];
      const ds = val ? parseDateSpec(val) : undefined;
      if (!ds) {
        return { stderr: `cal: invalid date '${val ?? ""}'\n` };
      }
      explicitDate = ds;
    } else if (arg === "-A" || arg === "-B") {
      const val = rawArgs[++i];
      const count = Number(val);
      if (!val || !Number.isSafeInteger(count) || count < 0) {
        return { stderr: `cal: invalid month count '${val ?? ""}'\n` };
      }
      if (ncalMode && (arg === "-A" ? afterMonths : beforeMonths) !== undefined) return { stderr: `cal: duplicate ${arg}\n` };
      if (arg === "-A") afterMonths = count;
      else beforeMonths = count;
    } else if (arg.startsWith("-") && arg.length > 1) {
      for (let j = 1; j < arg.length; j++) {
        const ch = arg[j]!;
        if (ch === "1") { spanMonths = 1; spanAround = false; }
        else if (ch === "3") { spanMonths = 3; spanAround = true; threeMonths = true; }
        else if (ch === "Y") spanMonths = 12;
        else if (ch === "c") {
          const value = arg.slice(j + 1) || rawArgs[++i];
          columns = parseColumnCount(value);
          if (columns === undefined) {
            return { stderr: `cal: invalid column count '${value ?? ""}'\n` };
          }
          break;
        }
        else if (ch === "s") firstWeekday = 0;
        else if (ch === "M" || (ch === "m" && !isNcalDefault)) firstWeekday = 1;
        else if (ch === "b" || ch === "C") { verticalLayout = false; if (ch === "C") ncalMode = false; }
        else if (ch === "N" || ch === "v") { verticalLayout = true; if (ch === "N") ncalMode = true; }
        else if (ch === "j") julian = true;
        else if (ch === "y") wholeYear = true;
        else if (ch === "S") {
          if (isNcalDefault && verticalLayout) firstWeekday = 0;
          else spanAround = true;
        }
        else if (ch === "h") noHighlight = true;
        else if (ch === "e" || ch === "o") {
          if (!ncalMode) return { stderr: `cal: -${ch} requires ncal mode\n` };
          easter = true;
          orthodox ||= ch === "o";
        }
        else if (ch === "H") {
          const value = arg.slice(j + 1) || rawArgs[++i];
          highlight = value ? parseHighlightDate(value, reform) : undefined;
          if (highlight === undefined) return { stderr: `cal: invalid highlight date '${value ?? ""}'\n` };
          break;
        }
        else if (ch === "w") {
          showWeeks = true;
          if (!isNcalDefault) {
            if (j + 1 < arg.length) weekValue = arg.slice(j + 1);
            break;
          }
        }
        else if (ch === "m" && isNcalDefault) {
          const rest = arg.slice(j + 1) || rawArgs[++i];
          if (!rest) {
            return { stderr: "cal: option requires an argument -- 'm'\n" };
          }
          const m = parseMonthOption(rest, locale, isNcalDefault);
          if (m === undefined) {
            return { stderr: `cal: '${rest}' is neither a month number (1..12) nor a name\n` };
          }
          if (ncalMode && explicitMonth !== undefined) return { stderr: "cal: duplicate month selection\n" };
          explicitMonth = m;
          break;
        } else if (ch === "n") {
          const rest = arg.slice(j + 1) || rawArgs[++i];
          const n = parseMonthCount(rest);
          if (n === undefined || n < 1 || n > lim.maxMonths) {
            return { stderr: `cal: invalid month count '${rest ?? ""}'\n` };
          }
          spanMonths = n;
          explicitMonthCount = true;
          break;
        } else if (ch === "A" || ch === "B") {
          const rest = arg.slice(j + 1) || rawArgs[++i];
          const count = Number(rest);
          if (!rest || !Number.isSafeInteger(count) || count < 0) {
            return { stderr: `cal: invalid month count '${rest ?? ""}'\n` };
          }
          if (ncalMode && (ch === "A" ? afterMonths : beforeMonths) !== undefined) return { stderr: `cal: duplicate -${ch}\n` };
          if (ch === "A") afterMonths = count;
          else beforeMonths = count;
          break;
        } else if (ch === "d") {
          const rest = arg.slice(j + 1) || rawArgs[++i];
          const ds = rest ? parseDateSpec(rest) : undefined;
          if (!ds) {
            return { stderr: `cal: invalid date '${rest ?? ""}'\n` };
          }
          explicitDate = ds;
          break;
        } else {
          return { stderr: `cal: invalid option -- '${ch}'\n` };
        }
      }
    } else {
      operands.push(arg);
    }
  }

  const selectedWeek = weekValue === undefined ? undefined : parseMonthCount(weekValue);
  if (weekValue !== undefined && (selectedWeek === undefined || selectedWeek < 1 || selectedWeek > 54)) {
    return { stderr: `cal: invalid week '${weekValue}': use 1..54\n` };
  }

  if (wholeYear && explicitMonthCount) {
    return { stderr: "cal: options --year and --months are mutually exclusive\n" };
  }

  if (ncalMode) {
    const offsets = afterMonths !== undefined || beforeMonths !== undefined;
    const givenMonth = operands.length >= 2;
    if (threeMonths && (offsets || wholeYear || (operands.length === 1 && explicitMonth === undefined
      && [...operands[0]!].every(char => char >= "0" && char <= "9")))) {
      return { stderr: "cal: -3 conflicts with month offsets or a whole year without a selected month\n" };
    }
    if ((explicitMonth !== undefined && givenMonth) || (wholeYear && (explicitMonth !== undefined || givenMonth || offsets))) {
      return { stderr: "cal: conflicting year, month or offset selections\n" };
    }
  }
  if (easter && (operands.length > 1 || (operands.length === 1 && (operands[0]!.length === 0 || [...operands[0]!].some(char => char < "0" || char > "9"))))) {
    return { stderr: "cal: Easter accepts only a year in 1..9999\n" };
  }

  if (afterMonths !== undefined || beforeMonths !== undefined) {
    spanMonths = (beforeMonths ?? 0) + 1 + (afterMonths ?? 0);
  }

  const epoch = context.env.SOURCE_DATE_EPOCH;
  const now = clock ? clock() : epoch !== undefined ? new Date(Number(epoch) * 1000) : new Date();
  let current;
  let zone: TimeZone;
  try {
    zone = new TimeZone(context.env.TZ ?? "UTC");
    current = zone.fields(BigInt(now.getTime()) * 1000000n);
  } catch (error) {
    return { stderr: `cal: ${error instanceof Error ? error.message : String(error)}\n` };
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
      return { stderr: `cal: invalid date '${operands[0]}'\n` };
    }
  } else if (operands.length === 1) {
    const y = Number(operands[0]);
    if (!/^\d+$/.test(operands[0]!) || y < 1 || y > 9999) {
      return { stderr: `cal: not a valid year ${operands[0]}\n` };
    }
    year = y;
    if (explicitMonth === undefined && explicitDate === undefined && spanMonths === undefined && selectedWeek === undefined) {
      wholeYear = true;
    }
  } else if (operands.length === 2) {
    const m = parseMonthSpec(operands[0]!, locale);
    if (m === undefined) {
      return { stderr: `cal: '${operands[0]}' is neither a month number (1..12) nor a name\n` };
    }
    const y = Number(operands[1]);
    if (!/^\d+$/.test(operands[1]!) || y < 1 || y > 9999) {
      return { stderr: `cal: not a valid year ${operands[1]}\n` };
    }
    month = m;
    year = y;
  } else if (operands.length === 3) {
    const m = parseMonthSpec(operands[1]!, locale);
    const y = Number(operands[2]);
    if (m === undefined || !/^\d+$/.test(operands[2]!) || y < 1 || y > 9999 || !isValidDay(operands[0]!, y, m, reform)) {
      return { stderr: "cal: invalid date arguments\n" };
    }
    month = m;
    year = y;
    highlight = calendarDay(year, month, Number(operands[0]), reform);
  } else if (operands.length > 3) {
    return { stderr: "cal: too many arguments\n" };
  }

  if (selectedWeek !== undefined) {
    const iso = ncalMode || firstWeekday === 1;
    const january = calendarDay(year, 1, 1, reform)!;
    let date = Math.max(january, firstWeekDay(year, reform, iso) + (selectedWeek - 1) * 7);
    if (date > calendarDay(year, 12, 31, reform)! && iso
      && calWeekNumber(year, january, reform, iso) === selectedWeek) date = january;
    if (date > calendarDay(year, 12, 31, reform)! || calWeekNumber(year, date, reform, iso) !== selectedWeek) {
      return { stderr: `cal: year ${year} doesn't have week ${selectedWeek}\n` };
    }
    let selectedMonth = 1;
    while (selectedMonth < 12 && date >= calendarDay(year, selectedMonth + 1, calendarDays(year, selectedMonth + 1, reform)[0]!, reform)!) selectedMonth++;
    if (operands.length === 1 && explicitMonth === undefined && explicitDate === undefined
      && [...operands[0]!].every(char => char >= "0" && char <= "9")) month = selectedMonth;
  }

  if (easter) {
    if (year < 1 || year > 9999) return { stderr: "cal: Easter year must be in 1..9999\n" };
    const date = easterDate(year, orthodox, reform === Infinity);
    const parts = new Intl.DateTimeFormat(locale.name, { day: "numeric", month: "long", year: "numeric", calendar: "gregory", timeZone: "UTC" }).formatToParts(date);
    const dayFirst = parts.findIndex(part => part.type === "day") < parts.findIndex(part => part.type === "month");
    const day = String(date.getUTCDate()).padStart(2, " ");
    const monthName = locale.months[date.getUTCMonth()]!;
    return { stdout: `${dayFirst ? `${day} ${monthName}` : `${monthName} ${day}`} ${year}\n` };
  }

  highlight ??= calendarDay(current.year, current.month, current.day, reform);
  const useColor = !noHighlight && color !== "never" && (color === "always" || context.shellPredicates?.terminal(1) === true);
  if (!useColor) highlight = undefined;

  const count = wholeYear ? 12 : spanMonths ?? 1;
  if (!Number.isSafeInteger(count) || count > lim.maxMonths) {
    return { stderr: "cal: month count exceeds size limit\n" };
  }

  const first = firstCalendarMonth(year, month, count, wholeYear, beforeMonths ?? 0, spanAround);
  if (first === undefined) {
    return { stderr: "cal: calendar span exceeds year range 1..9999\n" };
  }

  const gridWidth = (julian ? 27 : 20) + (!verticalLayout && showWeeks ? 3 : 0);
  const perRow = Math.min(count, columns ?? (verticalLayout && wholeYear ? (julian ? 3 : 4) : (julian ? 2 : 3)));
  let titleWidth = 0, weekdayWidth = 0;
  for (const title of locale.months) titleWidth = Math.max(titleWidth, title.length);
  for (const day of locale.weekdays) weekdayWidth = Math.max(weekdayWidth, day.length);
  // At most nine lines per month, plus a year heading and separator. Include
  // year/prefix padding, wide locale labels, highlight escapes and newlines.
  const monthCharacters = 10 * (Math.max(gridWidth, titleWidth + 9, weekdayWidth * 7 + 6) + 11) + 32;

  for (let start = 0; start < count; start += perRow) {
    const rowCount = Math.min(perRow, count - start);
    // Cover grid/date arrays and temporary cells, then UTF-16 grids, padded
    // lines, joined output and the UTF-8 write buffer (up to 3 bytes/code unit).
    const release = context.memoryBudget?.reserve(rowCount * (4096 + monthCharacters * 12));
    try {
      const lines: string[] = [];
      if (wholeYear && start === 0) {
        lines.push(verticalLayout
          ? centerText(String(year), (julian ? 24 : 18) * perRow)
          : columns === undefined && !showWeeks ? `${" ".repeat(28)}${year}` : centerText(String(year), (gridWidth + 2) * perRow - 2));
      }
      if (verticalLayout) {
        const grids = [];
        for (let index = 0; index < rowCount; index++) {
          yield;
          const total = first + start + index;
          grids.push(renderVerticalNcalMonth(Math.floor(total / 12), total % 12 + 1, {
            highlight, reform, firstWeekday, locale, julian, includeYearInHeader: !wholeYear, showWeeks, ncalMode, selectedWeek: useColor ? selectedWeek : undefined,
          }));
        }
        for (let line = 0; line < grids[0]!.length; line++) {
          lines.push(grids.map((grid, index) => index === 0 ? grid[line]! : grid[line]!.slice(line === 0 ? 4 : 2)).join(""));
        }
      } else {
        const grids = [];
        for (let index = 0; index < rowCount; index++) {
          yield;
          const total = first + start + index;
          grids.push(renderMonthGrid(Math.floor(total / 12), total % 12 + 1, {
            highlight, reform, firstWeekday, locale, julian, includeYearInHeader: !wholeYear, showWeeks, selectedWeek: useColor ? selectedWeek : undefined,
          }));
        }
        lines.push(grids.map(g => g.header.padEnd(gridWidth, " ")).join("  ") + "  ");
        lines.push(grids.map(g => g.dayHeader.padEnd(gridWidth, " ")).join("  ") + "  ");
        for (let week = 0; week < 6; week++) {
          lines.push(grids.map(g => g.weeks[week]!).join("  ") + "  ");
        }
      }
      if (start + perRow < count) lines.push("");
      yield `${lines.join("\n")}\n`;
    } finally {
      release?.();
    }
  }
  return { stdout: "" };
}

export function createCalCommand(options: CalCommandsOptions = {}): CommandDefinition {
  const lim = settings(options);
  return {
    name: "cal",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context: CommandContext): Promise<CommandResult> {
      context.signal.throwIfAborted();
      context.checkBudget?.();
      const output = calendarOutput(context, lim, options.clock);
      try {
        for (;;) {
          context.signal.throwIfAborted();
          const step = output.next();
          if (step.done) {
            if ("stderr" in step.value) {
              await writeBytes(context.stderr, encoder.encode(step.value.stderr), context.signal);
              return { exitCode: 1 };
            }
            if (step.value.stdout) await writeBytes(context.stdout, encoder.encode(step.value.stdout), context.signal);
            return { exitCode: 0 };
          }
          if (typeof step.value === "string") await writeBytes(context.stdout, encoder.encode(step.value), context.signal);
          else await yieldTurn(context.signal);
          context.checkBudget?.();
        }
      } finally {
        output.return({ stdout: "" });
      }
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
  if (rawArgs.includes("--help") || rawArgs.includes("--version")) return undefined;
  const output = calendarOutput({ command: cmdName, args: rawArgs, env: { ...env, SOURCE_DATE_EPOCH: sourceDateEpoch ?? env.SOURCE_DATE_EPOCH } }, {
    maxArgumentBytes: Infinity, maxMonths: 24,
  });
  let stdout = "";
  for (;;) {
    const step = output.next();
    if (step.done) return "stdout" in step.value ? (stdout + step.value.stdout).slice(0, -1) : undefined;
    if (typeof step.value === "string") stdout += step.value;
  }
}
