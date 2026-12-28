// Last Julian dates from the country table documented by FreeBSD 14 ncal(1).
const COUNTRIES: readonly (readonly [string, string, number, number, number])[] = [
  ["AL", "Albania", 1912, 11, 30], ["AT", "Austria", 1583, 10, 5],
  ["AU", "Australia", 1752, 9, 2], ["BE", "Belgium", 1582, 12, 14],
  ["BG", "Bulgaria", 1916, 3, 31], ["CA", "Canada", 1752, 9, 2],
  ["CH", "Switzerland", 1655, 2, 28], ["CN", "China", 1911, 12, 18],
  ["CZ", "Czech Republic", 1584, 1, 6], ["DE", "Germany", 1700, 2, 18],
  ["DK", "Denmark", 1700, 2, 18], ["ES", "Spain", 1582, 10, 4],
  ["FI", "Finland", 1753, 2, 17], ["FR", "France", 1582, 12, 9],
  ["GB", "United Kingdom", 1752, 9, 2], ["GR", "Greece", 1924, 3, 9],
  ["HU", "Hungary", 1587, 10, 21], ["IS", "Iceland", 1700, 11, 16],
  ["IT", "Italy", 1582, 10, 4], ["JP", "Japan", 1918, 12, 18],
  ["LT", "Lithuania", 1918, 2, 1], ["LU", "Luxembourg", 1582, 12, 14],
  ["LV", "Latvia", 1918, 2, 1], ["NL", "Netherlands", 1582, 12, 14],
  ["NO", "Norway", 1700, 2, 18], ["PL", "Poland", 1582, 10, 4],
  ["PT", "Portugal", 1582, 10, 4], ["RO", "Romania", 1919, 3, 31],
  ["RU", "Russia", 1918, 1, 31], ["SI", "Slovenia", 1919, 3, 4],
  ["SE", "Sweden", 1753, 2, 17], ["TR", "Turkey", 1926, 12, 18],
  ["US", "United States", 1752, 9, 2], ["YU", "Yugoslavia", 1919, 3, 4],
];

function dayNumber(year: number, month: number, day: number, julian: boolean): number {
  const a = Math.floor((14 - month) / 12);
  const y = year + 4800 - a;
  const m = month + 12 * a - 3;
  const base = day + Math.floor((153 * m + 2) / 5) + 365 * y + Math.floor(y / 4);
  return julian ? base - 32083 : base - Math.floor(y / 100) + Math.floor(y / 400) - 32045;
}

// The reform is the last absolute day using Julian calendar rules.
export function calendarDay(year: number, month: number, day: number, reform: number): number | undefined {
  const julianDay = dayNumber(year, month, day, true);
  const julian = julianDay <= reform;
  const leap = year % 4 === 0 && (julian || year % 100 !== 0 || year % 400 === 0);
  const length = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!;
  if (day < 1 || day > length) return undefined;
  const result = julian ? julianDay : dayNumber(year, month, day, false);
  return !julian && result <= reform ? undefined : result;
}

export function calendarDays(year: number, month: number, reform: number): number[] {
  const days: number[] = [];
  for (let day = 1; day <= 31; day++) {
    if (calendarDay(year, month, day, reform) !== undefined) days.push(day);
  }
  return days;
}

const CAL_LONG_OPTIONS = [
  "--help", "--version", "--one", "--three", "--twelve", "--columns",
  "--sunday", "--monday", "--vertical", "--julian", "--year", "--span",
  "--no-highlight", "--color", "--week", "--month", "--months", "--date",
  "--iso", "--reform",
];

export function historicalOptions(name: "cal" | "ncal", input: readonly string[], stopAtOperand: boolean): {
  args: string[]; reform: number; table?: string; error?: string;
} {
  const args: string[] = [];
  let reform = dayNumber(1752, 9, 2, true);
  let country = "US";
  let list = false;
  for (let i = 0; i < input.length; i++) {
    let arg = input[i]!;
    if (arg === "--") { args.push(...input.slice(i)); break; }
    if (stopAtOperand && (!arg.startsWith("-") || arg === "-")) {
      // The main parser must honor the same boundary as this preprocessing pass.
      args.push("--", ...input.slice(i));
      break;
    }
    // Resolve cal prefixes before either parser consumes options or their values.
    if (name === "cal" && arg.startsWith("--")) {
      const equals = arg.indexOf("=");
      const option = equals === -1 ? arg : arg.slice(0, equals);
      if (!CAL_LONG_OPTIONS.includes(option)) {
        const matches = CAL_LONG_OPTIONS.filter(candidate => candidate.startsWith(option));
        if (matches.length === 1) arg = matches[0]! + (equals === -1 ? "" : arg.slice(equals));
      }
    }
    if (arg === "--iso") { reform = -Infinity; continue; }
    if (arg === "--reform" || arg.startsWith("--reform=")) {
      const value = arg === "--reform" ? input[++i] : arg.slice(9);
      if (value === "gregorian" || value === "iso") reform = -Infinity;
      else if (value === "julian") reform = Infinity;
      else if (value === "1752") reform = dayNumber(1752, 9, 2, true);
      else return { args, reform, error: `invalid reform '${value ?? ""}'` };
      continue;
    }
    if (arg.startsWith("-") && !arg.startsWith("--")) {
      let remaining = "-";
      for (let j = 1; j < arg.length; j++) {
        const flag = arg[j]!;
        if (flag === "J") reform = Infinity;
        else if (flag === "p" && name === "ncal") list = true;
        else if (flag === "s" && name === "ncal") {
          const value = arg.slice(j + 1) || input[++i];
          const entry = COUNTRIES.find(([code]) => code === value);
          if (!entry) return { args, reform, error: `unknown country '${value ?? ""}'` };
          country = entry[0];
          reform = dayNumber(entry[2], entry[3], entry[4], true);
          break;
        } else {
          remaining += flag;
          // A week argument is optional and must be attached to -w.
          if (flag === "w" && name === "cal") {
            remaining += arg.slice(j + 1);
            break;
          }
          // Leave values belonging to other short options with their parser.
          if ("cnABdH".includes(flag) || (flag === "m" && name === "ncal")) {
            remaining += arg.slice(j + 1);
            if (j === arg.length - 1 && input[i + 1] !== undefined) {
              args.push(remaining, input[++i]!);
              remaining = "-";
            }
            break;
          }
        }
      }
      if (remaining !== "-") args.push(remaining);
    } else {
      args.push(arg);
      if (["--month", "--months", "--columns", "--date"].includes(arg) && input[i + 1] !== undefined) args.push(input[++i]!);
    }
  }
  if (!list) return { args, reform };
  const table = COUNTRIES.map(([code, label, y, m, d]) =>
    `${code === country ? "*" : " "} ${code} ${label.padEnd(14)} ${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`
  ).join("\n");
  return { args, reform, table };
}

export function easterDate(year: number, orthodox: boolean, julian: boolean): Date {
  // Meeus/Jones/Butcher computus; ncal uses Orthodox Easter before 1583.
  orthodox ||= year < 1583;
  const golden = year % 19;
  let paschal, weekday;
  if (orthodox) {
    paschal = (19 * golden + 15) % 30;
    weekday = (2 * (year % 4) + 4 * (year % 7) - paschal + 34) % 7;
  } else {
    const century = Math.floor(year / 100);
    const remainder = year % 100;
    const correction = Math.floor((century + 8) / 25);
    paschal = (19 * golden + century - Math.floor(century / 4)
      - Math.floor((century - correction + 1) / 3) + 15) % 30;
    weekday = (32 + 2 * (century % 4) + 2 * Math.floor(remainder / 4)
      - paschal - remainder % 4) % 7;
    weekday -= 7 * Math.floor((golden + 11 * paschal + 22 * weekday) / 451);
  }
  const value = paschal + weekday + 114;
  const month = Math.floor(value / 31);
  const day = value % 31 + 1;
  const offset = orthodox && !julian ? Math.floor(year / 100) - Math.floor(year / 400) - 2 : 0;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day + offset);
  return date;
}
