import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedXml } from "@poe-code/office-xml";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import { odtLength } from "./odt-length.js";
import { retainXmlText } from "./retained-xml-text.js";

/** Body pictures use content.xml automatic styles, not styles.xml automatic styles. */
export async function retainOdtDocxPictureStyles(xml: RetainedXml, storage: PagedStorage, signal: AbortSignal) {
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
        const bytes = new Uint8Array(72), view = new DataView(bytes.buffer);
        view.setFloat64(0, Number(!!mirror && new TextDecoder().decode(await storage.read(mirror.position, mirror.size)) === "horizontal"));
        const margin = await attribute(properties, "margin"), padding = await attribute(properties, "padding");
        for (const [index, side] of ["left", "top", "right", "bottom"].entries()) {
          const span = await attribute(properties, `margin-${side}`) ?? margin;
          if (span) view.setFloat64((index + 1) * 8, Math.round(odtLength(new TextDecoder().decode(await storage.read(span.position, span.size))) * 20));
        }
        for (const [index, side] of ["left", "top", "right", "bottom"].entries()) {
          const span = await attribute(properties, `padding-${side}`) ?? padding;
          if (span) view.setFloat64((index + 5) * 8, Math.max(0, Math.round(odtLength(new TextDecoder().decode(await storage.read(span.position, span.size))) * 20)));
        }
        await styles.set(name, {position: await storage.append(bytes), size: bytes.length});
      }
    }
  }
  for await (const frame of content.elements(0, content.count, ["frame"], true)) {
    const name = await attribute(frame, "style-name");
    const style = name && await styles.get(name);
    if (style) await frames.set(BigInt(frame.name.start), BigInt(style.position));
  }
  return frames;
}
