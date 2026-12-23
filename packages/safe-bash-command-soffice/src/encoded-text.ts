import { starCalcCsvEncoder } from "./starcalc-csv.js";

export const textEncodings: Readonly<Record<string, string>> = { UTF8: "76", "UTF-8": "76", UNICODE: "65535", "UTF-16": "65535", "UTF-16LE": "65535", "MS_1252": "1", "ISO_8859_1": "12" };

export function encodedText(bytes: Uint8Array, options: string | undefined): Uint8Array {
  const [charset = "UTF8", newline = "LF"] = options?.split(",") ?? [];
  const encoding = textEncodings[charset.toUpperCase()];
  if (!encoding || !["LF", "CRLF", "CR"].includes(newline)) throw new Error("Unsupported Text (encoded) charset or line ending");
  let text = new TextDecoder().decode(bytes).replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  if (newline !== "LF") text = text.replaceAll("\n", newline === "CRLF" ? "\r\n" : "\r");
  // Writer substitutes only punctuation unavailable in the selected encoding.
  if (encoding === "1" || encoding === "12") text = text.replaceAll("‐", "-").replaceAll("‑", "-");
  if (encoding === "12") text = text.replaceAll("–", "-").replaceAll("—", "-")
    .replaceAll("‘", "'").replaceAll("’", "'").replaceAll("“", '"').replaceAll("”", '"');
  return starCalcCsvEncoder(encoding).encode(encoding === "76" ? "\uFEFF" + text : text);
}
