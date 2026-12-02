import { dateLocale } from "@poe-code/spreadsheet-engine/formatting/date-locale";
import { formatText, type FormatHost } from "@poe-code/spreadsheet-engine/formatting/number-format";
import { parseFormatSections, selectFormatSection } from "@poe-code/spreadsheet-engine/formatting/sections";
import { scanFormat } from "@poe-code/spreadsheet-engine/formatting/numeric";
import { rendered } from "@poe-code/spreadsheet-engine/formulas/values";

const numberFormats: Readonly<Record<number, string>> = {
  1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00",
  5: '"$"#,##0_);("$"#,##0)', 6: '"$"#,##0_);[Red]("$"#,##0)',
  7: '"$"#,##0.00_);("$"#,##0.00)', 8: '"$"#,##0.00_);[Red]("$"#,##0.00)',
  9: "0%", 10: "0.00%", 11: "0.00E+00", 12: "# ?/?", 13: "# ??/??",
  14: "m/d/yyyy", 15: "d-mmm-yy", 16: "d-mmm", 17: "mmm-yy", 18: "h:mm AM/PM",
  19: "h:mm:ss AM/PM", 20: "h:mm", 21: "h:mm:ss", 22: "m/d/yyyy h:mm",
  37: "#,##0 ;(#,##0)", 38: "#,##0 ;[Red](#,##0)",
  39: "#,##0.00;(#,##0.00)", 40: "#,##0.00;[Red](#,##0.00)",
  41: '_(* #,##0_);_(* (#,##0);_(* "-"_);_(@_)',
  42: '_("$"* #,##0_);_("$"* (#,##0);_("$"* "-"_);_(@_)',
  43: '_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)',
  44: '_("$"* #,##0.00_);_("$"* (#,##0.00);_("$"* "-"??_);_(@_)',
  45: "mm:ss", 46: "[h]:mm:ss", 47: "mmss.0", 48: "##0.0E+0", 49: "@"
};

/** Render numeric cells as displayed or in the standard format of their type. */
export function xlsxDisplayText(raw: string, format: string | number | undefined, date1904: boolean, saveAsShown = true, valueFormat?: string): string {
  let pattern = typeof format === "number" ? numberFormats[format] : format;
  if (!raw.trim() || !Number.isFinite(Number(raw))) return raw;
  if (!pattern || pattern.toLowerCase() === "general") return xlsxGeneralNumber(Number(raw));
  const host: FormatHost = {
    rounding: "decimal",
    book: { dateSystem: date1904 ? "1904" : "1900" },
    context: {
      signal: new AbortController().signal, environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: Infinity, outputBytes: Infinity, cells: Infinity, sheets: Infinity, operations: Infinity }, own() {}
    }, tick() {}
  };
  let value = Number(raw);
  if (!saveAsShown) {
    // LibreOffice uses the first section's type even when later sections hide values.
    const section = parseFormatSections(pattern, host)[0]!;
    const tokens = scanFormat(section.pattern, host).filter(token => !token.literal).map(token => token.text.toLowerCase());
    if (tokens.includes("%")) return `${Number((value * 100).toPrecision(15))}%`;
    const time = tokens.some(token => token === "h" || token === "s");
    const date = tokens.some(token => token === "y" || token === "d") || !time && tokens.includes("m");
    if (!date && !time) return xlsxGeneralNumber(value);
    const iso = scanFormat(section.pattern, host).map(token => token.text.toLowerCase()).join("").startsWith("yyyy-mm-dd");
    pattern = date ? iso ? "yyyy-mm-dd" : section.locale ? dateLocale(section.locale).standardDate : "mm/dd/yyyy" : "hh:mm:ss AM/PM";
    if (date && (time || !Number.isInteger(value))) pattern += " hh:mm:ss";
    if (!date && (value < 0 || value >= 1)) pattern = "[hh]:mm:ss";
    // Calc keeps up to seven fractional digits, with at least two. Round away
    // binary noise from the date serial before extracting the fractional seconds.
    const decimals = Math.abs(value) < 1 ? 9 : Math.max(2, Math.min(9, 10 - Math.ceil(Math.log10(Math.abs(value)))));
    const seconds = Number((Math.abs(value % 1) * 86400).toFixed(decimals));
    if (!date && time && Math.abs(seconds - Math.round(seconds)) > 0.00001) {
      let fraction = Math.round((seconds % 1) * 1e7).toString().padStart(7, "0");
      while (fraction.length > 2 && fraction.endsWith("0")) fraction = fraction.slice(0, -1);
      pattern = (tokens.includes("[") || value < 0 || value >= 1 ? "[hh]" : "hh") + ":mm:ss";
      // The display formatter supports milliseconds; emit the CSV fraction as
      // a literal and format whole seconds so it cannot round into the next second.
      pattern += `".${fraction}"`;
      value = Math.sign(value) * (Math.floor(Math.abs(value)) + Math.floor(seconds) / 86400);
    }
  }
  const display = calcDateDisplay(value, pattern, host, valueFormat);
  const result = formatText({ kind: "number", value: display?.value ?? value }, display?.pattern ?? pattern,
    display ? { ...host, book: { dateSystem: "1904" } } : host);
  return result.kind === "string" ? result.value : raw;
}

/** LibreOffice's automatic format keeps exact integers and otherwise uses 15 significant digits. */
function xlsxGeneralNumber(value: number): string {
  if (Number.isSafeInteger(value)) return String(value);
  const [coefficient, power] = Math.abs(value).toExponential(14).split("e");
  const exponent = Number(power), sign = value < 0 ? "-" : "";
  let mantissa = coefficient!;
  while (mantissa.endsWith("0")) mantissa = mantissa.slice(0, -1);
  if (mantissa.endsWith(".")) mantissa = mantissa.slice(0, -1);
  if (exponent <= -15 || exponent >= 15)
    return `${sign}${mantissa}E${exponent < 0 ? "-" : "+"}${String(Math.abs(exponent)).padStart(3, "0")}`;
  const digits = mantissa.split(".").join(""), point = exponent + 1;
  if (point <= 0) return sign + "0." + "0".repeat(-point) + digits;
  if (point >= digits.length) return sign + digits + "0".repeat(point - digits.length);
  return sign + digits.slice(0, point) + "." + digits.slice(point);
}

/** Calc TEXT uses fixed decimals for small fractions, not width-dependent General display. */
export function calcTextGeneralNumber(value: number): string {
  let magnitude = Math.abs(value);
  if (magnitude === 0 || magnitude > 1e-4) return rendered({ kind: "number", value });
  // Calc's preview formatter retains 15 significant digits, at most 300 decimal places.
  if (magnitude < 1e-286) magnitude = Math.round(magnitude * 1e300) / 1e300;
  if (magnitude === 0) return "0";
  const [coefficient, power] = magnitude.toExponential(14).split("e");
  let digits = coefficient!.split(".").join("");
  while (digits.endsWith("0")) digits = digits.slice(0, -1);
  return (value < 0 ? "-" : "") + "0." + "0".repeat(-Number(power) - 1) + digits;
}

/** Strict ISO dates only: do not guess locale-dependent dates or normalize invalid days. */
export function xlsxDateSerial(text: string): number | undefined {
  if (text.length !== 10 || text[4] !== "-" || text[7] !== "-") return undefined;
  for (let index = 0; index < text.length; index++) {
    if (index !== 4 && index !== 7 && (text[index]! < "0" || text[index]! > "9")) return undefined;
  }
  const year = Number(text.slice(0, 4)), month = Number(text.slice(5, 7)), day = Number(text.slice(8));
  if (year < 1900) return undefined;
  const timestamp = Date.UTC(year, month - 1, day), date = new Date(timestamp);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  // Excel reserves serial 60 for the nonexistent 1900-02-29.
  return (timestamp - Date.UTC(1899, 11, 31)) / 86400000 + (timestamp >= Date.UTC(1900, 2, 1) ? 1 : 0);
}

/** Adapt numeric Calc calendar/clock displays; Excel storage and arithmetic stay intact. */
export function calcDateDisplay(value: number, pattern: string, host: FormatHost, valueFormat?: string): { value: number; pattern: string } | undefined {
  if (!Number.isFinite(value) || pattern.toLowerCase() === "general") return undefined;
  const section = selectFormatSection(parseFormatSections(pattern, host), value).section;
  const tokens = scanFormat(section.pattern, host).filter(token => !token.literal).map(token => token.text.toLowerCase());
  const time = tokens.includes("h") || tokens.includes("s");
  const date = tokens.includes("y") || tokens.includes("d") || !time && tokens.includes("m");
  if (!date || tokens.includes("[")) return undefined;
  // Calc's calendar uses milliseconds since 1970, independently of its clock.
  // Consequently a value within half a millisecond of midnight can display
  // tomorrow's date while still showing 23:59:59 (Calendar_gregorian).
  // Typed ODS dates already use the engine calendar, whose early 1900
  // serials omit the phantom leap day. Preserve that date while applying
  // the same Calc clock precision as untyped spreadsheet numbers.
  const unixDays = value - (host.book.dateSystem === "1904" ? 24107 : valueFormat && value < 60 ? 25568 : 25569);
  const day = Math.floor(Math.round(unixDays * 86400000) / 86400000);
  // tools::Time::GetClock removes binary noise before truncating seconds. Its
  // precision depends on the calendar's epoch-adjusted serial, not the input.
  const decimals = Math.abs(unixDays) < 1 ? 9 : Math.max(2, Math.min(9, 10 - Math.ceil(Math.log10(Math.abs(unixDays)))));
  const rawSeconds = (unixDays - Math.floor(Number(unixDays.toPrecision(15)))) * 86400;
  const roundedSeconds = Number(rawSeconds.toFixed(decimals));
  const seconds = rawSeconds <= 0 || rawSeconds >= 86400 ? 0 : roundedSeconds >= 86400 ? rawSeconds : roundedSeconds;
  const decimal = tokens.indexOf(".");
  let digits = 0;
  if (decimal >= 0) while (tokens[decimal + 1 + digits] === "0") digits++;
  const scale = 10 ** Math.min(digits, 3);
  // Fractional seconds may round, but must not carry into a whole second.
  const fraction = seconds - Math.floor(seconds);
  const roundedFraction = Math.round(fraction * scale);
  const units = Math.floor(seconds) * scale + (roundedFraction >= scale ? Math.floor(fraction * scale) : roundedFraction);
  // Render on the 1904 calendar, which has no phantom Excel leap day.
  let selected = section.pattern;
  if (section.fill) selected = selected.slice(0, section.fill.offset) + "*" + section.fill.character + selected.slice(section.fill.offset);
  return { value: day + 24107 + units / (86400 * scale), pattern: (section.locale ? `[$-${section.locale}]` : "") + selected };
}
