import { PdfError } from "../errors.js";

/** XML's byte-order signatures must be recognized before text-format dispatch. */
export function formDataDecoder(bytes: Uint8Array): TextDecoder {
  if ((bytes[0] === 0 && bytes[1] === 0) || (bytes[2] === 0 && bytes[3] === 0)) {
    throw new PdfError("E_PARSE", "Unsupported XFDF encoding: UTF-32");
  }
  const encoding = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0x3c && bytes[1] === 0)
    ? "utf-16le" : (bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0 && bytes[1] === 0x3c)
      ? "utf-16be" : "utf-8";
  return new TextDecoder(encoding, { fatal: encoding !== "utf-8" });
}

export function checkFormXmlDeclaration(instruction: string): void {
  if (!instruction.startsWith("xml") || instruction[3]?.trim()) return;
  const at = instruction.indexOf("encoding");
  if (at < 0) return;
  const assignment = instruction.slice(at + 8).trimStart();
  if (!assignment.startsWith("=")) return;
  const quoted = assignment.slice(1).trimStart(), quote = quoted[0];
  if (quote !== '"' && quote !== "'") return;
  const encoding = quoted.slice(1, quoted.indexOf(quote, 1)).toLowerCase();
  if (!["utf-8", "utf-16", "utf-16le", "utf-16be"].includes(encoding)) {
    throw new PdfError("E_PARSE", `Unsupported XFDF encoding: ${encoding}`);
  }
}
