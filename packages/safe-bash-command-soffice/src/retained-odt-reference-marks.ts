import type {RetainedXml} from "@poe-code/office-xml";
import {IntegerTable, type PagedStorage} from "@poe-code/safe-fs/storage";
import {OfficeXml, SpanMap} from "./retained-office-xml.js";
import {retainXmlText} from "./retained-xml-text.js";

/** Only referenced point marks become Word bookmarks; range marks have separate semantics. */
export async function retainOdtReferenceMarks(xml: RetainedXml, storage: PagedStorage, signal: AbortSignal) {
  const index = new OfficeXml(xml, storage, signal);
  await index.retain();
  const targets = new SpanMap(storage, signal), bookmarks = new IntegerTable(storage);
  let referenced = false;
  for await (const element of index.elements(0, index.count, ["reference-ref"], true)) {
    const format = await index.attribute(element, "reference-format"), ref = await index.attribute(element, "ref-name");
    if (!format || format.length > 32 || !ref) continue;
    let value = "";
    for await (const bytes of xml.value(format, true)) value += new TextDecoder().decode(bytes);
    if (value !== "text" && value !== "page") continue;
    const key = await retainXmlText(storage, xml.read(ref), signal, false);
    if (!key.size) continue;
    await targets.set(key, {position: 0, size: 0});
    referenced = true;
  }
  if (!referenced) return {targets, bookmarks};
  for await (const element of index.elements(0, index.count, ["reference-mark"], true)) {
    const name = await index.attribute(element, "name");
    if (!name) continue;
    const key = await retainXmlText(storage, xml.read(name), signal, false);
    const target = await targets.get(key);
    if (!target || target.size) continue;
    await targets.set(key, key);
    await bookmarks.set(BigInt(element.name.start), 1n);
  }
  return {targets, bookmarks};
}
