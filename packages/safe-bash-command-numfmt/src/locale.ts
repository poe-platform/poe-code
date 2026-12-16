import { byteText } from "./presentation.js";

export function numericLocale(name: string) {
  const fallback = { decimal: ".", thousands: "", groups: [3, 3], valid: true };
  if (["c", "posix", "c.utf-8", "c.utf8"].includes(name.toLowerCase())) return fallback;
  const language = name.split(".")[0]!.split("_").join("-");
  try {
    if (name.includes("@") || !Intl.NumberFormat.supportedLocalesOf([language]).length) return { ...fallback, valid: false };
    const parts = new Intl.NumberFormat(language, { numberingSystem: "latn", useGrouping: true }).formatToParts(123456789.5);
    const integers = parts.filter(part => part.type === "integer");
    const encoder = new TextEncoder();
    return {
      decimal: byteText(encoder.encode(parts.find(part => part.type === "decimal")!.value)),
      thousands: byteText(encoder.encode(parts.find(part => part.type === "group")?.value ?? "")),
      groups: integers.slice(-2).reverse().map(part => part.value.length),
      valid: true,
    };
  } catch {
    return { ...fallback, valid: false };
  }
}

export function localizeNumber(text: string, locale: ReturnType<typeof numericLocale>, grouped: boolean): string {
  const point = text.indexOf(".");
  let integral = point < 0 ? text : text.slice(0, point);
  if (grouped && locale.thousands) {
    const negative = integral.startsWith("-");
    let end = integral.length;
    let width = locale.groups[0]!;
    let result = "";
    while (end - Number(negative) > width) {
      result = locale.thousands + integral.slice(end - width, end) + result;
      end -= width;
      width = locale.groups[1] ?? width;
    }
    integral = integral.slice(0, end) + result;
  }
  return integral + (point < 0 ? "" : locale.decimal + text.slice(point + 1));
}
