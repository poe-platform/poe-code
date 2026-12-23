import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {IntegerTable, PagedStorage} from "@poe-code/safe-fs/storage";
import type {XmlElement} from "@poe-code/safe-fs/xml";
import {openRetainedXml} from "@poe-code/office-xml";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import {retainOdtText} from "./retained-odt.js";
import {retainTextPdf} from "./retained-pdf.js";

/** Resolve only page fields; the encoded TXT parser retains its text and separators. */
export async function odtTextPageFields(input: Uint8Array, content: Uint8Array, root: XmlElement, fields: Map<XmlElement, string>, signal: AbortSignal): Promise<void> {
  const fs = createMemoryFuseFileSystem(), context = {fs, cwd: "/", env: {}, signal};
  const storage = new PagedStorage(context);
  try {
    const position = storage.allocate(input.length);
    for (let offset = 0; offset < input.length; offset += 16384) {
      signal.throwIfAborted();
      await storage.write(position + offset, input.subarray(offset, offset + 16384));
    }
    const document = new RetainedOfficeBlocks(storage, signal), values = new IntegerTable(storage);
    await retainOdtText(storage, {position, size: input.length}, context, {blocks: document});
    await retainTextPdf(storage, document, document.snapshot(), "", context, undefined, 1, values);
    const xml = await openRetainedXml((async function* () {
      for (let offset = 0; offset < content.length; offset += 16384) {
        signal.throwIfAborted();
        yield content.subarray(offset, offset + 16384);
      }
    })(), {signal, workingStorage: {fs, directory: "/"}});
    try {
      const pending = [root], decoder = new TextDecoder();
      for await (const token of xml.tokens()) {
        signal.throwIfAborted();
        if (token.kind !== "start-name") continue;
        // Both parsers visit start tags in document order. Pair the existing
        // tree with layout's UTF-8 source offsets, including non-ASCII text.
        const field = pending.pop()!;
        pending.push(...[...field.children].reverse());
        if (!fields.has(field)) continue;
        const size = Number(await values.get(BigInt(token.range.start * 2 + 1)) ?? 0n);
        if (size) fields.set(field, decoder.decode(await storage.read(Number(await values.get(BigInt(token.range.start * 2))), size)));
      }
    } finally {await xml.close();}
  } finally {
    try {await storage.close();} finally {await fs.destroy();}
  }
}
