import type { EncryptPdfOptions } from "@poe-code/pdf-ast";
import { pdfaPart } from "./pdfa-part.js";

/** Fail closed for incomplete password requests; PDF/A forbids encryption. */
export function pdfEncryption(filterOptions?: string): EncryptPdfOptions | undefined {
  if (pdfaPart(filterOptions)) return;
  let filter;
  try { filter = JSON.parse(filterOptions ?? "{}"); } catch { return; }
  const unwrap = (key: string) => {
    const value = filter?.[key];
    return value && typeof value === "object" && "value" in value ? value.value : value;
  };
  const encrypt = unwrap("EncryptFile"), password = unwrap("DocumentOpenPassword");
  if ((encrypt === undefined || encrypt === false || encrypt === "false") && (password === undefined || password === "")) return;
  if ((encrypt !== true && encrypt !== "true") || typeof password !== "string" || !password)
    throw new Error("PDF password encryption requires EncryptFile=true and a nonempty DocumentOpenPassword");
  return {userPassword: password, revision: 6};
}
