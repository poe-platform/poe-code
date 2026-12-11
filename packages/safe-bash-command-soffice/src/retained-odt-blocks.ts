import type { PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedXml } from "@poe-code/office-xml";
import { OfficeXml, type OfficeElement, type SpanMap } from "./retained-office-xml.js";
import type { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import { retainXmlText } from "./retained-xml-text.js";
import { odtImagePath, odtImagePlacement } from "./odt-image.js";

/** ODT PDF blocks retain text, frame order and packaged media in caller storage. */
export async function retainOdtBlocks(xml: RetainedXml, storage: PagedStorage, signal: AbortSignal, blocks: RetainedOfficeBlocks, resources: SpanMap): Promise<void> {
  const index = new OfficeXml(xml, storage, signal);
  await index.retain();
  const attribute = async (element: OfficeElement, name: string, maximum = 64) => {
    const range = await index.attribute(element, name);
    if (!range) return undefined;
    if (range.length > maximum) throw new Error("Invalid ODT image attribute");
    const decoder = new TextDecoder(); let value = "";
    for await (const bytes of xml.value(range, true)) value += decoder.decode(bytes, {stream: true});
    return value + decoder.decode();
  };
  const text = (first: number, end: number) => retainXmlText(storage, (async function* () {
    for (let at = first; at < end; at++) {
      const token = await index.token(at);
      if (token.kind === "text") yield* xml.read(token.range);
    }
  })(), signal);
  const paragraph = async (first: number, end: number, heading: boolean) => {
    const span = await text(first, end);
    if (span.size) await blocks.paragraph(span, heading);
  };
  const frame = async (element: OfficeElement) => {
    for await (const image of index.elements(element.open + 1, element.end, ["image"], true)) {
      const path = odtImagePath(await attribute(image, "href", 4096));
      const bytes = new TextEncoder().encode(path), position = await storage.append(bytes);
      const resource = await resources.get({position, size: bytes.length});
      if (!resource?.size) throw new Error("Missing referenced ODT image");
      const placement = odtImagePlacement(await attribute(element, "width"), await attribute(element, "height"), await attribute(element, "anchor-type"), await attribute(element, "x"), await attribute(element, "y"));
      await blocks.addImage(resource, placement.width, placement.height, 0, false, false, undefined, placement.pagePosition);
      // ODF permits alternate representations in one frame. Use its first image.
      break;
    }
  };
  for await (const element of index.elements(0, index.count, ["p", "h", "table", "frame"], true)) {
    const tag = await index.name(element.name);
    if (tag === "frame") { await frame(element); continue; }
    if (tag === "table") {
      blocks.beginTable();
      for await (const row of index.elements(element.open + 1, element.end, ["table-row"])) {
        for await (const cell of index.elements(row.open + 1, row.end, ["table-cell"], true)) await blocks.cell(await text(cell.open + 1, cell.end));
        await blocks.endRow();
      }
      await blocks.endTable();
      continue;
    }
    let first = element.open + 1;
    for await (const image of index.elements(first, element.end, ["frame"], true)) {
      await paragraph(first, image.first, tag === "h");
      await frame(image);
      first = image.end + 1;
    }
    await paragraph(first, element.end, tag === "h");
  }
  if (!blocks.snapshot().count) await blocks.paragraph(await text(0, index.count), false);
}
