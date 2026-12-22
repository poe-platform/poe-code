import type {RetainedXml} from "@poe-code/office-xml";
import {IntegerTable, type PagedStorage} from "@poe-code/safe-fs/storage";
import {OfficeXml, SpanMap} from "./retained-office-xml.js";
import {retainXmlText} from "./retained-xml-text.js";

/** Resolve caption identities before emitting either forward or backward REF fields. */
export async function retainOdtSequenceReferences(xml: RetainedXml, storage: PagedStorage, signal: AbortSignal) {
  const index = new OfficeXml(xml, storage, signal);
  await index.retain();
  const targets = new SpanMap(storage, signal), bookmarks = new IntegerTable(storage);
  let referenced = false;
  for await (const element of index.elements(0, index.count, ["sequence-ref"], true)) {
    const format = await index.attribute(element, "reference-format"), ref = await index.attribute(element, "ref-name");
    if (!format || format.length > 32 || !ref) continue;
    let value = "";
    for await (const bytes of xml.value(format, true)) value += new TextDecoder().decode(bytes);
    if (value !== "value") continue;
    const key = await retainXmlText(storage, xml.read(ref), signal, false);
    if (!key.size) continue;
    await targets.set(key, {position: 0, size: 0});
    referenced = true;
  }
  if (!referenced) return {targets, bookmarks};
  const counters = new SpanMap(storage, signal), encoder = new TextEncoder();
  for await (const element of index.elements(0, index.count, ["sequence"], true)) {
    const name = await index.attribute(element, "name");
    if (!name) continue;
    const sequence = await retainXmlText(storage, xml.read(name), signal, false);
    if (!sequence.size) continue;
    const ordinal = (await counters.get(sequence))?.size ?? 0;
    await counters.set(sequence, {position: 0, size: ordinal + 1});
    const ref = await index.attribute(element, "ref-name");
    if (!ref) continue;
    const key = await retainXmlText(storage, xml.read(ref), signal, false);
    if (!await targets.get(key)) continue;
    const position = await storage.append(encoder.encode("Ref_"));
    for (let offset = 0; offset < sequence.size; offset += 16384) {
      signal.throwIfAborted();
      await storage.append(new Uint8Array(await storage.read(sequence.position + offset, Math.min(16384, sequence.size - offset))));
    }
    const suffix = encoder.encode(`${ordinal}_number_only`);
    await storage.append(suffix);
    const size = 4 + sequence.size + suffix.length;
    await targets.set(key, {position, size});
    await bookmarks.set(BigInt(element.name.start * 2), BigInt(position));
    await bookmarks.set(BigInt(element.name.start * 2 + 1), BigInt(size));
  }
  return {targets, bookmarks};
}
