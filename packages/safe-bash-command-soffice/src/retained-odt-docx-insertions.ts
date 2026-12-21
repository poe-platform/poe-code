import type { RetainedXml } from "@poe-code/office-xml";
import type { PagedStorage } from "@poe-code/safe-fs/storage";
import { OfficeXml, SpanMap } from "./retained-office-xml.js";
import { retainXmlText } from "./retained-xml-text.js";
import { escapeHtmlText } from "./html.js";
import type { SofficeSnapshot } from "./retained-input.js";

/** Keep revision identities and author strings in caller-owned paged storage. */
export async function retainOdtDocxInsertions(xml: RetainedXml, storage: PagedStorage, signal: AbortSignal): Promise<SpanMap> {
  const index = new OfficeXml(xml, storage, signal), regions = new SpanMap(storage, signal);
  await index.retain();
  const encoder = new TextEncoder();
  for await (const region of index.elements(0, index.count, ["changed-region"])) {
    const id = await index.attribute(region, "id");
    if (!id) continue;
    const insertion = await index.elements(region.open + 1, region.end, ["insertion"], true).next();
    if (insertion.done) continue;
    const key = await retainXmlText(storage, xml.read(id), signal, false);
    let author: SofficeSnapshot | undefined, date = "";
    for await (const info of index.elements(insertion.value.open + 1, insertion.value.end, ["change-info"])) {
      for await (const part of index.elements(info.open + 1, info.end, ["creator", "date"])) {
        const name = await index.name(part.name);
        const value = await retainXmlText(storage, xml.read(part.body), signal);
        if (name === "creator") author = value;
        else if (value.size && value.size <= 64) {
          const stamp = new TextDecoder().decode(await storage.read(value.position, value.size));
          const parsed = new Date(stamp.endsWith("Z") || stamp.slice(10).includes("+") || stamp.slice(10).includes("-") ? stamp : stamp + "Z");
          if (Number.isFinite(parsed.getTime())) date = parsed.toISOString().replace(".000Z", "Z");
        }
      }
    }
    const position = storage.allocate(0);
    let size = 0;
    const append = async (text: string) => {
      const bytes = encoder.encode(text);
      await storage.append(bytes); size += bytes.length;
    };
    await append(' w:author="');
    const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
    for (let offset = 0; author && offset < author.size; offset += 16384) {
      signal.throwIfAborted();
      await append(escapeHtmlText(decoder.decode(await storage.read(author.position + offset, Math.min(16384, author.size - offset)), {stream: true})));
    }
    await append(escapeHtmlText(decoder.decode()) + '"' + (date ? ` w:date="${date}"` : ""));
    await regions.set(key, {position, size});
  }
  return regions;
}
