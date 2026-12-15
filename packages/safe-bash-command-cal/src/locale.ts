export function calendarLocale(env: Readonly<Record<string, string | undefined>>) {
  const requested = (env.LC_ALL || env.LC_TIME || env.LANG || "C").split(".")[0]!.split("@")[0]!.replaceAll("_", "-");
  let name = "en-US";
  if (requested !== "C" && requested !== "POSIX") {
    try {
      name = Intl.DateTimeFormat.supportedLocalesOf(requested)[0] ?? name;
    } catch { /* Invalid or unsupported locales retain the sandbox's C default. */ }
  }
  // Node exposes weekInfo; newer Intl implementations expose getWeekInfo().
  const locale = new Intl.Locale(name) as Intl.Locale & {
    weekInfo?: { firstDay: number };
    getWeekInfo?: () => { firstDay: number };
  };
  const firstWeekday = (locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 7;
  const month = new Intl.DateTimeFormat(name, { month: "long", calendar: "gregory", timeZone: "UTC" });
  const shortMonth = new Intl.DateTimeFormat(name, { month: "short", calendar: "gregory", timeZone: "UTC" });
  const weekday = new Intl.DateTimeFormat(name, { weekday: "short", timeZone: "UTC" });
  return {
    name,
    firstWeekday: firstWeekday % 7,
    months: Array.from({ length: 12 }, (_, i) => month.format(new Date(Date.UTC(2026, i, 1)))),
    shortMonths: Array.from({ length: 12 }, (_, i) => shortMonth.format(new Date(Date.UTC(2026, i, 1)))),
    weekdays: Array.from({ length: 7 }, (_, i) => [...weekday.format(new Date(Date.UTC(2026, 2, i + 1)))].slice(0, 2).join("")),
  };
}
