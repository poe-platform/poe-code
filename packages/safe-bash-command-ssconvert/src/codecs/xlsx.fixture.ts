import type { CapabilityContext } from "../contracts.js";
import { createZipCodec } from "@poe-code/office-package";

export const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 1000, sheets: 3, operations: 1000 } };
export const ss = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
export const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
export const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
export async function fixture(parts: Readonly<Record<string, string>>, compression: "store" | "deflate" = "store") {
  const zip = createZipCodec();
  const limits = { maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000,
    maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096 };
  const entries = [];
  for (const [name, text] of Object.entries(parts)) entries.push(await zip.makeZipEntry(name, new TextEncoder().encode(text),
    { modified: new Date("2000-01-01Z"), mode: 0o644, directory: false, symlink: false, compression }, limits, context.signal));
  return zip.writeZipArchive({ entries, comment: new Uint8Array() }, limits, context.signal);
}
export function parts(sheet: string, workbook = `<workbook xmlns="${ss}" xmlns:r="${rel}"><workbookPr date1904="1"/><sheets><sheet name="Résumé" sheetId="7" r:id="s"/></sheets></workbook>`) {
  return { "_rels/.rels": `<Relationships xmlns="${pkg}"><Relationship Id="w" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": workbook,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${pkg}"><Relationship Id="s" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ss}">${sheet}</worksheet>` };
}
