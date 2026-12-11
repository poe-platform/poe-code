import type { PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedXml } from "@poe-code/office-xml";
import { OfficeXml, type OfficeElement, type SpanMap } from "./retained-office-xml.js";
import type { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import { retainXmlText } from "./retained-xml-text.js";
import { RetainedSpans } from "./retained-spans.js";
import { retainOdtSizes } from "./retained-odt-sizes.js";
import { odtImagePath, odtImagePlacement } from "./odt-image.js";

/** ODT PDF blocks retain text, frame order and packaged media in caller storage. */
export async function retainOdtBlocks(xml: RetainedXml, storage: PagedStorage, signal: AbortSignal, blocks: RetainedOfficeBlocks, resources: SpanMap, stylesXml?: RetainedXml): Promise<void> {
  const index = new OfficeXml(xml, storage, signal);
  await index.retain();
  const definitions = stylesXml ? new OfficeXml(stylesXml, storage, signal) : undefined;
  if (definitions) await definitions.retain();
  const fontSize = await retainOdtSizes(index, definitions, storage, signal);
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
  const paragraph = async (first: number, end: number, heading: boolean, element: OfficeElement) => {
    const runs = new RetainedSpans(storage, signal), formats = new RetainedSpans(storage, signal);
    let size = await fontSize(element, "paragraph"), stack = 0, length = 0, trim = -1, last = 0;
    for (let at = first; at < end; at++) {
      const token = await index.token(at);
      if (token.kind === "start-name" && await index.name(token.range) === "span") {
        for await (const span of index.elements(at, end, ["span"], true, true)) {
          if (!(await index.token(span.open)).empty) {
            const bytes = new Uint8Array(16), view = new DataView(bytes.buffer);
            view.setFloat64(0, stack); view.setFloat64(8, size ?? 0);
            stack = storage.allocate(16); await storage.write(stack, bytes);
            size = await fontSize(span, "text", size);
          }
          at = span.open; break;
        }
      } else if (token.kind === "end-name" && await index.name(token.range) === "span" && stack) {
        const bytes = await storage.read(stack, 16), view = new DataView(bytes.buffer, bytes.byteOffset, 16);
        stack = view.getFloat64(0); size = view.getFloat64(8) || undefined;
      } else if (token.kind === "text") {
        const run = await retainXmlText(storage, xml.read(token.range), signal, false);
        const decoder = new TextDecoder(); let offset = length;
        const inspect = (text: string) => { for (const char of text) {
          const point = char.codePointAt(0)!, bytes = point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
          if (char.trim()) { if (trim < 0) trim = offset; last = offset + bytes; }
          offset += bytes;
        } };
        for (let offset = 0; offset < run.size; offset += 16384) inspect(decoder.decode(await storage.read(run.position + offset, Math.min(16384, run.size - offset)), {stream: true}));
        inspect(decoder.decode());
        if (size !== undefined) {
          const bytes = new Uint8Array(96), view = new DataView(bytes.buffer);
          view.setFloat64(0, length); view.setFloat64(8, run.size); view.setFloat64(72, size);
          const position = storage.allocate(96); await storage.write(position, bytes);
          await formats.add({position, size: 96});
        }
        await runs.add(run); length += run.size;
      }
    }
    if (trim >= 0) {
      const joined = await runs.finish();
      await blocks.paragraph({position: joined.position + trim, size: last - trim}, heading, await formats.finish(), -trim);
    }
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
      await paragraph(first, image.first, tag === "h", element);
      await frame(image);
      first = image.end + 1;
    }
    await paragraph(first, element.end, tag === "h", element);
  }
  if (!blocks.snapshot().count) await blocks.paragraph(await text(0, index.count), false);
}
