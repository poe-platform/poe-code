import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedXml } from "@poe-code/office-xml";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import { retainXmlText } from "./retained-xml-text.js";

/** Body pictures use content.xml automatic styles, not styles.xml automatic styles. */
export async function retainOdtDocxPictureReflection(xml: RetainedXml, storage: PagedStorage, signal: AbortSignal) {
  const content = new OfficeXml(xml, storage, signal);
  await content.retain();
  const styles = new SpanMap(storage, signal), frames = new IntegerTable(storage);
  const attribute = async (element: OfficeElement, name: string) => {
    const range = await content.attribute(element, name);
    if (!range) return undefined;
    if (range.length > 4096) throw new Error("Invalid ODT image attribute");
    return retainXmlText(storage, xml.value(range, true), signal, false);
  };
  for await (const automatic of content.elements(0, content.count, ["automatic-styles"])) {
    for await (const style of content.elements(automatic.open + 1, automatic.end, ["style"], true)) {
      const family = await attribute(style, "family"), name = await attribute(style, "name");
      if (!family || !name || new TextDecoder().decode(await storage.read(family.position, family.size)) !== "graphic") continue;
      for await (const properties of content.elements(style.open + 1, style.end, ["graphic-properties"], true)) {
        const mirror = await attribute(properties, "mirror");
        if (mirror && new TextDecoder().decode(await storage.read(mirror.position, mirror.size)) === "horizontal")
          await styles.set(name, mirror);
      }
    }
  }
  for await (const frame of content.elements(0, content.count, ["frame"], true)) {
    const name = await attribute(frame, "style-name");
    if (name && await styles.get(name)) await frames.set(BigInt(frame.name.start), 1n);
  }
  return frames;
}
