import type { PdfCosDict, PdfCosNode } from "../ast.js";

/** Keep application data, but regenerate xref/security fields and discard the
 * LibreOffice checksum of the old file bytes. */
export function applicationTrailer(trailer: PdfCosDict | undefined): Record<string, PdfCosNode> {
  return Object.fromEntries((trailer?.entries ?? [])
    .filter(entry => !["Size", "Root", "Info", "Encrypt", "ID", "Prev", "XRefStm", "Type", "W", "Index", "Length", "Filter", "DecodeParms", "DL", "DocChecksum"].includes(entry.key.decoded))
    .map(entry => [entry.key.decoded, entry.value]));
}
