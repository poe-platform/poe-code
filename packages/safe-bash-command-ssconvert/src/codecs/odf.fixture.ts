import type { CapabilityContext } from "../contracts.js";
import { createZipCodec } from "@poe-code/office-package";

export const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 1000, sheets: 3, operations: 1000 } };
export const office = "urn:oasis:names:tc:opendocument:xmlns:office:1.0";
export const table = "urn:oasis:names:tc:opendocument:xmlns:table:1.0";
export const text = "urn:oasis:names:tc:opendocument:xmlns:text:1.0";
export function content(body: string, styles = "") {
  return `<office:document-content xmlns:office="${office}" xmlns:table="${table}" xmlns:text="${text}" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" office:version="1.2"><office:automatic-styles>${styles}</office:automatic-styles><office:body><office:spreadsheet>${body}</office:spreadsheet></office:body></office:document-content>`;
}
export async function fixture(parts: Readonly<Record<string, string>>) {
  const zip = createZipCodec(); const limits = { maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000,
    maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096 };
  const entries = [];
  for (const [name, source] of Object.entries(parts)) entries.push(await zip.makeZipEntry(name, new TextEncoder().encode(source),
    { modified: new Date("2000-01-01Z"), mode: 0o644, directory: false, symlink: false, compression: "deflate" }, limits, context.signal));
  return zip.writeZipArchive({ entries, comment: new Uint8Array() }, limits, context.signal);
}
