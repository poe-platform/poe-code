import type {RetainedXml} from "@poe-code/office-xml";
import {IntegerTable, type PagedStorage} from "@poe-code/safe-fs/storage";
import {OfficeXml, SpanMap} from "./retained-office-xml.js";
import {retainXmlText} from "./retained-xml-text.js";

/** Resolve range text before emitting XE instructions; names and values stay in paged storage. */
export async function retainOdtIndexMarks(xml: RetainedXml, storage: PagedStorage, signal: AbortSignal) {
  const index = new OfficeXml(xml, storage, signal);
  await index.retain();
  const ends = new SpanMap(storage, signal), fields = new IntegerTable(storage), fieldEnds = new IntegerTable(storage);
  const encoder = new TextEncoder();
  for await (const element of index.elements(0, index.count, ["alphabetical-index-mark-end"], true)) {
    const id = await index.attribute(element, "id");
    if (id) await ends.set(await retainXmlText(storage, xml.read(id), signal, false), {position: element.first, size: element.name.start});
  }
  for await (const element of index.elements(0, index.count, ["alphabetical-index-mark", "alphabetical-index-mark-start"], true)) {
    const range = await index.name(element.name) === "alphabetical-index-mark-start";
    const id = range && await index.attribute(element, "id");
    const end = id ? await ends.get(await retainXmlText(storage, xml.read(id), signal, false)) : undefined;
    const value = await index.attribute(element, "string-value");
    if (range ? !end || end.position <= element.open : !value) continue;
    const key1 = await index.attribute(element, "key1"), key2 = await index.attribute(element, "key2");
    // Resolve range whitespace with the same explicit space/tab/break semantics as body runs.
    async function* text(): AsyncGenerator<Uint8Array> {
      for (const key of [key1, key2]) if (key?.length) {yield* xml.read(key); yield encoder.encode(":");}
      if (!range) {yield* xml.read(value!); return;}
      for (let at = element.open + 1; at < end!.position; at++) {
        const token = await index.token(at);
        if (token.kind === "text") yield* xml.read(token.range);
        if (token.kind !== "start-name") continue;
        const name = await index.name(token.range);
        if (name === "tab") yield encoder.encode("&#9;");
        if (name === "line-break") yield encoder.encode("&#10;");
        if (name !== "s") continue;
        let count = 1, attribute = "";
        while (++at < end!.position) {
          const part = await index.token(at);
          if (part.kind === "start-end") break;
          if (part.kind === "attribute-name") attribute = await index.name(part.range);
          if (part.kind === "attribute-value" && attribute === "c") {
            if (part.range.length > 32) throw new Error("Invalid ODT space count");
            let value = "";
            for await (const bytes of xml.value(part.range, true)) value += new TextDecoder().decode(bytes);
            count = Number(value);
            if (!Number.isSafeInteger(count) || count < 1) throw new Error("Invalid ODT space count");
          }
        }
        const spaces = new Uint8Array(Math.min(count, 16384)).fill(32);
        for (let offset = 0; offset < count; offset += spaces.length) {
          signal.throwIfAborted(); yield spaces.subarray(0, Math.min(spaces.length, count - offset));
        }
      }
    }
    const entry = await retainXmlText(storage, text(), signal, false);
    await fields.set(BigInt(element.name.start * 2), BigInt(entry.position));
    await fields.set(BigInt(element.name.start * 2 + 1), BigInt(entry.size));
    if (end) await fieldEnds.set(BigInt(end.size), 1n);
  }
  return {fields, fieldEnds};
}
