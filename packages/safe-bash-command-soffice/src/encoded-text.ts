import { starCalcCsvEncoder } from "./starcalc-csv.js";

export const textEncodings: Readonly<Record<string, string>> = { UTF8: "76", "UTF-8": "76", UNICODE: "65535", "UTF-16": "65535", "UTF-16LE": "65535", "MS_1252": "1", "ISO_8859_1": "12" };

/** The C/POSIX locale selects ASCII unless the filter explicitly selects a charset. */
export function localeTextEncoder(env: Readonly<Record<string, string | undefined>>, options?: string): ((bytes: Uint8Array, stream: boolean) => Uint8Array) | undefined {
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG;
  if (locale !== "C" && locale !== "POSIX" || textEncodings[(options?.split(",")[0] ?? "").toUpperCase()]) return undefined;
  const decoder = new TextDecoder();
  return (bytes, stream) => Uint8Array.from(decoder.decode(bytes, { stream }), character => character.codePointAt(0)! < 128 ? character.charCodeAt(0) : 63);
}

/** One decoder and signature per output; retain CRLF pairs across storage chunks. */
export function encodedTextEncoder(options: string | undefined): (bytes: Uint8Array, stream: boolean) => Uint8Array {
  const [charset = "UTF8", newline = "LF"] = options?.split(",") ?? [];
  const encoding = textEncodings[charset.toUpperCase()];
  if (!encoding || !["LF", "CRLF", "CR"].includes(newline)) throw new Error("Unsupported Text (encoded) charset or line ending");
  const decoder = new TextDecoder(), encoder = starCalcCsvEncoder(encoding);
  let pendingCR = false, first = true;
  return (bytes, stream) => {
    let text = (pendingCR ? "\r" : "") + decoder.decode(bytes, {stream});
    pendingCR = stream && text.endsWith("\r");
    if (pendingCR) text = text.slice(0, -1);
    text = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
    if (newline !== "LF") text = text.replaceAll("\n", newline === "CRLF" ? "\r\n" : "\r");
    // Writer substitutes only punctuation unavailable in the selected encoding.
    if (encoding === "1" || encoding === "12") text = text.replaceAll("‐", "-").replaceAll("‑", "-");
    if (encoding === "12") text = text.replaceAll("–", "-").replaceAll("—", "-")
      .replaceAll("‘", "'").replaceAll("’", "'").replaceAll("“", '"').replaceAll("”", '"');
    if (first && encoding === "76") text = "\uFEFF" + text;
    first = false;
    return encoder.encode(text);
  };
}
