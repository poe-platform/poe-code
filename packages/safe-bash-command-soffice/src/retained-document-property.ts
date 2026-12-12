import { openRetainedXmlDocument } from "@poe-code/office-xml";
import type { PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";

/** Decode an authored document property, retaining its bytes in caller storage. */
export async function retainDocumentProperty(storage: PagedStorage, source: SofficeSnapshot, context: RetainedSofficeContext, localName: string, namespace = "http://purl.org/dc/elements/1.1/", separator?: string): Promise<SofficeSnapshot | undefined> {
  const { signal } = context;
  const xml = await openRetainedXmlDocument((async function* () {
    for (let at = 0; at < source.size; at += 16384) {
      signal.throwIfAborted();
      yield new Uint8Array(await storage.read(source.position + at, Math.min(16384, source.size - at)));
    }
  })(), { signal, workingStorage: { fs: context.fs, directory: context.cwd } });
  const equals = async (bytes: AsyncIterable<Uint8Array>, value: string) => {
    let at = 0;
    for await (const chunk of bytes) for (const byte of chunk) if (byte !== value.charCodeAt(at++)) return false;
    return at === value.length;
  };
  try {
    let result: {position: number; size: number} | undefined;
    for await (const node of xml.elements(xml.root)) {
      if (node.kind !== "element" || !await equals(xml.raw(node.localName), localName) ||
          !await equals(xml.namespace(node), namespace)) continue;
      if (result) {
        const bytes = new TextEncoder().encode(separator);
        await storage.append(bytes); result.size += bytes.length;
      } else result = {position: storage.allocate(0), size: 0};
      // OOXML imports a compressed keyword list; ODF keyword content is literal.
      const tokenize = localName === "keywords" && namespace === "http://schemas.openxmlformats.org/package/2006/metadata/core-properties";
      let delimiter = false;
      for await (let bytes of xml.text(node)) {
        signal.throwIfAborted();
        if (tokenize) {
          const output = new Uint8Array(bytes.length * 2);
          let size = 0;
          for (const byte of bytes) {
            const nextDelimiter = byte === 32 || byte === 44 || byte === 59 || byte === 58 || byte === 9;
            if (nextDelimiter) {
              if (!delimiter) { output[size++] = 44; output[size++] = 32; }
            } else output[size++] = byte;
            delimiter = nextDelimiter;
          }
          bytes = output.subarray(0, size);
        }
        await storage.append(bytes); result.size += bytes.length;
      }
      if (separator === undefined) return result;
    }
    return result;
  } finally { await xml.close(); }
}
