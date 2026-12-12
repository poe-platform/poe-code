import type { CapabilityContext } from "../contracts.js";
import { createZipCodec } from "@poe-code/office-package";

export const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 1000, sheets: 3, operations: 1000 } };
export const limits = { maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000,
  maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096 };
export async function unpackOdf(bytes: Uint8Array) {
  const zip = createZipCodec();
  const archive = await zip.readZipArchive(bytes, limits, context.signal);
  const parts = new Map<string, string>();
  for (const entry of archive.entries) {
    const chunks: Uint8Array[] = [];
    for await (const chunk of zip.decodeZipEntry(entry, limits, context.signal)) chunks.push(chunk);
    parts.set(entry.name, Buffer.concat(chunks).toString("utf8"));
  }
  return { parts, archive };
}
