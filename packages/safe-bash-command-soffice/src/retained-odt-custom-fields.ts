import {openRetainedXmlDocument} from "@poe-code/office-xml";
import type {PagedStorage} from "@poe-code/safe-fs/storage";
import {SpanMap} from "./retained-office-xml.js";
import type {RetainedSofficeContext, SofficeSnapshot} from "./retained-input.js";

/** Named field values stay in caller storage, including arbitrarily long names and strings. */
export async function retainOdtCustomFieldValues(storage: PagedStorage, source: SofficeSnapshot, context: RetainedSofficeContext): Promise<{values: SpanMap; dates: SpanMap}> {
  const {signal} = context, values = new SpanMap(storage, signal), dates = new SpanMap(storage, signal);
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
  const retain = async (source: AsyncIterable<Uint8Array>) => {
    const result = {position: storage.allocate(0), size: 0};
    for await (const bytes of source) for (let at = 0; at < bytes.length; at += 16384) {
      signal.throwIfAborted();
      const chunk = bytes.subarray(at, at + 16384);
      await storage.append(chunk); result.size += chunk.length;
    }
    return result;
  };
  try {
    const namespace = "urn:oasis:names:tc:opendocument:xmlns:meta:1.0";
    for await (const property of xml.elements(xml.root)) {
      signal.throwIfAborted();
      if (property.kind !== "element" || await small(xml.raw(property.localName)) !== "user-defined" || await small(xml.namespace(property)) !== namespace) continue;
      let name, type = "string";
      for await (const attribute of xml.attributes(property)) {
        if (await small(xml.namespace(attribute)) !== namespace) continue;
        const local = await small(xml.raw(attribute.localName));
        if (local === "name") name = attribute;
        if (local === "value-type") type = await small(xml.text(attribute));
      }
      if (!name) continue;
      const key = await retain(xml.text(name));
      if (type === "string") { await values.set(key, await retain(xml.text(property))); continue; }
      let value = (await small(xml.text(property))).trim();
      if (type === "boolean") {
        if (!["true", "false", "1", "0"].includes(value)) continue;
        value = value === "true" || value === "1" ? "true" : "false";
      } else if (type === "float") {
        if (!value || !Number.isFinite(Number(value))) continue;
        value = String(Number(value));
      } else if (type !== "date" || !Number.isFinite(Date.parse(value))) continue;
      const bytes = new TextEncoder().encode(value);
      await (type === "date" ? dates : values).set(key, {position: await storage.append(bytes), size: bytes.length});
    }
    return {values, dates};
  } finally {await xml.close();}
}
