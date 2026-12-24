import "@formatjs/intl-getcanonicallocales/polyfill-force.js";
import "@formatjs/intl-locale/polyfill-force.js";
import "@formatjs/intl-numberformat/polyfill-force.js";
import "@formatjs/intl-datetimeformat/polyfill-force.js";

const intl = globalThis.Intl;
const loaded = new Set();
let cached;
const zones = intl.DateTimeFormat.tzData;
for (const name of JSON.parse(globalThis.__localeData("tz:names"))) zones[name] ??= [];

globalThis.__services.intl = (_operation, [locales, options, method, time]) => {
  const original = globalThis.Intl;
  globalThis.Intl = intl;
  try {
    for (const requested of ["en", ...intl.getCanonicalLocales(locales)]) {
      let locale = requested;
      while (locale) {
        if (!loaded.has(locale)) {
          const source = globalThis.__localeData(locale);
          if (source) {
            const data = JSON.parse(source);
            intl.NumberFormat.__addLocaleData(...data.number);
            for (const entry of data.date) {
              for (const [alias, calendar] of Object.entries(entry.formatAliases))
                entry.data.formats[alias] = entry.data.formats[calendar];
              for (const calendar of Object.keys(entry.data.calendarData))
                entry.data.calendarData[calendar] = {
                  ...entry.data,
                  ...entry.data.calendarData[calendar],
                  calendarData: undefined
                };
              for (const alias of entry.aliases) {
                intl.DateTimeFormat.localeData[alias] = entry.data;
                intl.DateTimeFormat.availableLocales.add(alias);
              }
              intl.DateTimeFormat.__defaultLocale ||= entry.aliases[0];
            }
            loaded.add(locale);
          }
        }
        const end = locale.lastIndexOf("-");
        locale = end < 0 ? "" : locale.slice(0, end);
      }
    }
    const key = JSON.stringify([locales, options]);
    if (cached?.key !== key) {
      cached = { key, formatter: new intl.DateTimeFormat(locales, options) };
    }
    const formatter = cached.formatter;
    const zone = formatter.resolvedOptions().timeZone;
    if (zones[zone]?.length === 0) {
      const source = globalThis.__localeData(`tz:${zone}`);
      if (source) {
        intl.DateTimeFormat.__addTZData(JSON.parse(source));
        Object.assign(zones, intl.DateTimeFormat.tzData);
        intl.DateTimeFormat.tzData = zones;
      }
    }
    return method === "resolvedOptions" ? formatter.resolvedOptions() : formatter[method](time);
  } finally {
    globalThis.Intl = original;
  }
};
