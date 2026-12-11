import { createZipCodec, createStoredZipEntries } from "@poe-code/office-package";
import { parseXml } from "@poe-code/safe-fs/xml";
import { resolvePath } from "@poe-code/safe-fs/core";
import type { CapabilityContext, RangeSource, Workbook, ImportedValue } from "@poe-code/spreadsheet-engine";
import { odfChildren, odfObject, odfAttributes } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { printWork } from "@poe-code/spreadsheet-engine/rendering/print/pagination";

/** Retain only referenced worksheet image bytes alongside the imported anchors. */
export async function retainXlsxPhotos(book: Workbook, input: Uint8Array | RangeSource, context: CapabilityContext): Promise<Workbook> {
  const tick = printWork(context), drawings = new Map<string, Set<string>>();
  for (const sheet of book.sheets) for (const record of sheet.unsupportedRecords ?? []) {
    tick();
    if (record.kind !== "wsDr") continue;
    const pending = [record.data], ids = new Set<string>();
    while (pending.length) {
      tick();
      const value = pending.pop(), object = odfObject(value);
      if (object?.name === "blip" && object.namespace === "http://schemas.openxmlformats.org/drawingml/2006/main") {
        const namespaces = odfObject(object.attributeNamespaces);
        const id = Object.entries(odfAttributes(value)).find(([key]) => key.slice(key.indexOf(":") + 1) === "embed"
          && namespaces?.[key] === "http://schemas.openxmlformats.org/officeDocument/2006/relationships")?.[1];
        if (!id) throw new Error("Missing XLSX worksheet photo relationship");
        ids.add(id);
      }
      pending.push(...odfChildren(value));
    }
    if (ids.size) drawings.set(record.source, ids);
  }
  if (!drawings.size) return book;
  const codec = createZipCodec(undefined, { rejectDuplicateNames: true, zip64: true });
  const limits = { maxArchiveBytes: Math.min(context.limits.inputBytes, context.limits.compressedBytes ?? Infinity),
    maxEntryBytes: Math.min(context.limits.inputBytes, context.limits.inflatedBytes ?? Infinity),
    maxTotalBytes: Math.min(context.limits.inputBytes, context.limits.inflatedBytes ?? Infinity),
    maxMembers: context.limits.zipEntries ?? context.limits.workbookNodes ?? Infinity,
    maxPathBytes: context.limits.inputBytes, maxDepth: context.limits.xmlDepth ?? 256,
    maxPaxBytes: context.limits.inputBytes, maxTextBytes: context.limits.workbookTextBytes ?? context.limits.inputBytes, chunkSize: 16384 };
  const source = input instanceof Uint8Array ? undefined : {
    size: input.size, async read(position: number, maximum: number) {
      return (await input.read(position, Math.min(16384, maximum), { signal: context.signal })).slice();
    }
  };
  const stored = source && context.createWorkingStorage ? createStoredZipEntries(context.createWorkingStorage.bind(context), source) : undefined;
  try {
    const entries = stored ? (await codec.readZipArchive(source!, limits, context.signal, {
      storage: stored.storage, onEntry: entry => stored.set(entry)
    }), stored) : new Map((source ? await codec.readZipArchive(source, limits, context.signal)
      : await codec.readZipArchive(input as Uint8Array, limits, context.signal)).entries.map(entry => [entry.name, entry]));
    let total = 0;
    async function read(path: string): Promise<Uint8Array> {
      const entry = await entries.get(path);
      if (!entry || entry.directory || entry.symlink) throw new Error("Missing XLSX worksheet photo resource: " + path);
      total += entry.size;
      const compressed = "compressedSize" in entry ? entry.compressedSize : entry.data.length;
      if (total > limits.maxTotalBytes || entry.size > (context.limits.zipRatio ?? Infinity) * Math.max(1, compressed))
        throw new Error("XLSX worksheet photo resource limit exceeded");
      tick(entry.size);
      const result = new Uint8Array(entry.size);
      let offset = 0;
      for await (const bytes of codec.decodeZipEntry(entry, limits, context.signal)) {
        context.signal.throwIfAborted();
        result.set(bytes, offset);
        offset += bytes.length;
      }
      return result;
    }
    const resources = new Map<string, Record<string, ImportedValue>>(), images = new Map<string, string>();
    for (const [drawing, ids] of drawings) {
      const slash = drawing.lastIndexOf("/"), base = drawing.slice(0, slash + 1);
      const raw = await read(base + "_rels/" + drawing.slice(slash + 1) + ".rels");
      const relations = parseXml(new TextDecoder().decode(raw), {
        maxDepth: limits.maxDepth, maxNodes: context.limits.workbookNodes ?? context.limits.operations, onElement: () => tick()
      });
      const values: Record<string, ImportedValue> = Object.create(null);
      for (const id of ids) {
        tick();
        const relation = relations.children.find(node => node.localName === "Relationship"
          && node.namespace === "http://schemas.openxmlformats.org/package/2006/relationships"
          && node.attributes.some(a => a.localName === "Id" && a.value === id));
        const attrs = Object.fromEntries((relation?.attributes ?? []).map(a => [a.localName, a.value]));
        if (attrs.Type !== "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" || attrs.TargetMode === "External" || !attrs.Target)
          throw new Error("Missing XLSX worksheet photo relationship: " + id);
        const target = decodeURIComponent(attrs.Target);
        if (["\\", ":", "?", "#"].some(c => target.includes(c))) throw new Error("Invalid XLSX worksheet photo target");
        const path = resolvePath("/" + base, target).slice(1);
        let encoded = images.get(path);
        if (encoded === undefined) {
          const bytes = await read(path);
          let binary = "";
          for (let offset = 0; offset < bytes.length; offset += 8192) {
            tick(); binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
          }
          encoded = btoa(binary);
          images.set(path, encoded);
        }
        values[id] = encoded;
      }
      resources.set(drawing, values);
    }
    return { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, unsupportedRecords: (sheet.unsupportedRecords ?? []).map(record =>
      record.kind === "wsDr" && resources.has(record.source) ? { ...record, data: { ...odfObject(record.data), images: resources.get(record.source)! } } : record) })) };
  } finally { await stored?.close(); }
}
