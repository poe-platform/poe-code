import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { OfficeXml, SpanMap } from "./retained-office-xml.js";
import { retainXmlText } from "./retained-xml-text.js";

/** Resolve revision markers in document order, including ranges across paragraphs. */
export async function retainOdtInsertions(index: OfficeXml, storage: PagedStorage, signal: AbortSignal): Promise<IntegerTable> {
  const regions = new SpanMap(storage, signal), inserted = new IntegerTable(storage);
  let count = 0;
  for await (const region of index.elements(0, index.count, ["changed-region"])) {
    const id = await index.attribute(region, "id");
    if (!id) continue;
    const insertion = await index.elements(region.open + 1, region.end, ["insertion"], true).next();
    if (!insertion.done) {
      const key = await retainXmlText(storage, index.xml.value(id, true), signal, false);
      await regions.set(key, {position: await storage.append(Uint8Array.of(0)), size: 1});
      count++;
    }
  }
  if (!count) return inserted;
  let active = 0;
  const markers = index.elements(0, index.count, ["change-start", "change-end"], true)[Symbol.asyncIterator]();
  let marker = await markers.next();
  for (let at = 0; at < index.count; at++) {
    if (!marker.done && marker.value.first === at) {
      const element = marker.value, id = await index.attribute(element, "change-id");
      if (id) {
        const key = await retainXmlText(storage, index.xml.value(id, true), signal, false);
        const state = await regions.get(key);
        if (state) {
          const before = (await storage.read(state.position, 1))[0]!;
          const after = Number(await index.name(element.name) === "change-start");
          active += after - before;
          await storage.write(state.position, Uint8Array.of(after));
        }
      }
      at = element.end;
      marker = await markers.next();
    } else {
      const token = await index.token(at);
      if (active && (token.kind === "text" || token.kind === "start-name")) await inserted.set(BigInt(at), 1n);
    }
  }
  return inserted;
}
