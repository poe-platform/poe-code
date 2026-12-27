import localeData from "./locales.json" with { type: "json" };

// LC_TIME strings from glibc release/2.39/master, localedata/locales.
// The Free Software Foundation claims no copyright interest in this locale data.
interface DateLocale {
  abday: string[];
  day: string[];
  abmon: string[];
  mon: string[];
  alt_mon?: string[];
  ab_alt_mon?: string[];
  am_pm: string[];
  d_t_fmt: string;
  d_fmt: string;
  t_fmt: string;
  t_fmt_ampm?: string;
  date_fmt?: string;
  era?: string[];
  era_d_fmt?: string;
  era_t_fmt?: string;
  era_d_t_fmt?: string;
  alt_digits?: string[];
}

export function dateLocale(name: string): DateLocale | undefined {
  const [base, modifier] = name.split("@");
  const key = base!.split(".")[0]! + (modifier ? `@${modifier}` : "");
  return Object.hasOwn(localeData, key) ? (localeData as Record<string, DateLocale>)[key] : undefined;
}

export function dateEra(locale: DateLocale | undefined, year: number, month: number, day: number) {
  const date = year * 10000 + month * 100 + day;
  for (const entry of locale?.era ?? []) {
    const [direction, offset, start, end, name, format] = entry.split(":") as [string, string, string, string, string, string];
    const boundary = (value: string): number => {
      if (value === "+*") return Infinity;
      if (value === "-*") return -Infinity;
      const [y, m, d] = value.split("/").map(Number) as [number, number, number];
      return (y < 0 ? y + 1 : y) * 10000 + m * 100 + d;
    };
    const first = boundary(start), last = boundary(end);
    if (date < Math.min(first, last) || date > Math.max(first, last)) continue;
    const startYear = Number(start.split("/")[0]);
    // Locale era dates have no year zero; calendar fields use astronomical years.
    const elapsed = year - startYear - (startYear < 0 && year >= 0 ? 1 : 0);
    return { name, format, year: Number(offset) + elapsed * (direction === "+" ? 1 : -1) * (last < first ? -1 : 1) };
  }
  return undefined;
}
