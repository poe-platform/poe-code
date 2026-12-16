import type { PdfOutputIntentWarning } from "@poe-code/pdf-ast";

export function outputIntentWarning(warning: PdfOutputIntentWarning, path: string): string {
  if (warning.kind !== "missing") return warning.kind === "different"
    ? "Syntax Warning: Output intents differs, remove them all\n"
    : "Syntax Warning: Invalid output intent dict, missing required OutputConditionIdentifier\n";
  let identifier = "";
  for (const byte of warning.identifier) { if (byte === 0) break; identifier += String.fromCharCode(byte); }
  return `Syntax Warning: Output intent ${identifier} missing in pdf ${path}, removed\n`;
}
