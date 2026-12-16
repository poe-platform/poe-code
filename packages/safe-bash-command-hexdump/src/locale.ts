import { Budget, raw } from "./internal.js";

export const ASCII_CHAR = Array.from({ length: 256 }, (_, byte) => byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : ".");

export function formatLocale(budget: Budget): { characters: readonly string[]; decimalPoint: string } {
  const env = budget.context.env;
  budget.assertOpen();
  const ctype = env.LC_ALL || env.LC_CTYPE || env.LANG || "C";
  budget.assertOpen();
  const numeric = env.LC_ALL || env.LC_NUMERIC || env.LANG || "C";
  budget.charge(ctype.length + numeric.length);
  budget.buffered((ctype.length + numeric.length) * 6);
  let characters: readonly string[] = ASCII_CHAR;
  let decimalPoint = ".";
  const encoding = ctype.split(".")[1]?.split("@")[0]?.toLowerCase();
  if (encoding && encoding !== "utf-8" && encoding !== "utf8") {
    budget.charge(256);
    budget.retain(256 * 10);
    try {
      const decoder = new TextDecoder(encoding, { fatal: true });
      const byte = new Uint8Array(1);
      characters = ASCII_CHAR.map((character, value) => {
        if (value < 128) return character;
        // WHATWG aliases ISO-8859-1 to Windows-1252; libc retains C1 controls.
        if (encoding.startsWith("iso") && value < 160) return ".";
        byte[0] = value;
        try {
          const decoded = decoder.decode(byte);
          return decoded && !/[\p{Cc}\p{Cs}\p{Cn}]/u.test(decoded) ? String.fromCharCode(value) : ".";
        } catch { return "."; }
      });
    } catch { /* Unsupported encodings retain C byte classification. */ }
  }
  const requested = numeric.split(".")[0]!.split("@")[0]!.replaceAll("_", "-");
  if (requested !== "C" && requested !== "POSIX") {
    try {
      const locale = Intl.NumberFormat.supportedLocalesOf(requested)[0];
      if (locale) decimalPoint = new Intl.NumberFormat(locale, { numberingSystem: "latn" })
        .formatToParts(1.5).find(part => part.type === "decimal")!.value;
    } catch { /* Invalid or unsupported locales retain the C decimal point. */ }
  }
  return { characters, decimalPoint: raw(new TextEncoder().encode(decimalPoint)) };
}
