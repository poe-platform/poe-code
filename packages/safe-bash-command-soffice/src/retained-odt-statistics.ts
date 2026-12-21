import {openRetainedXmlDocument} from "@poe-code/office-xml";
import type {PagedStorage} from "@poe-code/safe-fs/storage";
import type {RetainedSofficeContext, SofficeSnapshot} from "./retained-input.js";

const properties = new Map([
  ["page-count", "Pages"],
  ["word-count", "Words"],
  ["character-count", "CharactersWithSpaces"],
  ["non-whitespace-character-count", "Characters"],
  ["paragraph-count", "Paragraphs"]
]);

/** Export authored counts only; body fields and recalculated statistics are separate. */
export async function odtDocumentStatistics(storage: PagedStorage, source: SofficeSnapshot, context: RetainedSofficeContext): Promise<string> {
  const {signal} = context;
  const xml = await openRetainedXmlDocument((async function* () {
    for (let at = 0; at < source.size; at += 16384) {
      signal.throwIfAborted();
      yield new Uint8Array(await storage.read(source.position + at, Math.min(16384, source.size - at)));
    }
  })(), {signal, workingStorage: {fs: context.fs, directory: context.cwd}});
  const small = async (source: AsyncIterable<Uint8Array>) => {
    let value = "";
    for await (const bytes of source) {
      if (value.length + bytes.length > 128) return "";
      value += new TextDecoder().decode(bytes);
    }
    return value;
  };
  try {
    const namespace = "urn:oasis:names:tc:opendocument:xmlns:meta:1.0";
    for await (const node of xml.elements(xml.root)) {
      signal.throwIfAborted();
      if (await small(xml.raw(node.localName)) !== "document-statistic" || await small(xml.namespace(node)) !== namespace) continue;
      const counts = new Map<string, number>();
      for await (const attribute of xml.attributes(node)) {
        signal.throwIfAborted();
        if (await small(xml.namespace(attribute)) !== namespace) continue;
        const name = properties.get(await small(xml.raw(attribute.localName)));
        if (!name) continue;
        const value = (await small(xml.text(attribute))).trim();
        if (!value || [...value].some(character => character < "0" || character > "9")) continue;
        const count = Number(value);
        // Extended-property counts are nonnegative signed 32-bit integers.
        if (Number.isInteger(count) && count <= 2147483647) counts.set(name, count);
      }
      return [...counts].map(([name, count]) => `<${name}>${count}</${name}>`).join("");
    }
    return "";
  } finally {await xml.close();}
}
