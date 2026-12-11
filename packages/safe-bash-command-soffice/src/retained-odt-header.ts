import {odtLength} from "./odt-length.js";
import type { RetainedXml } from "@poe-code/office-xml";
import type { PagedStorage } from "@poe-code/safe-fs/storage";
import { DocxStoryContent } from "./docx-stories.js";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import type { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import type { SofficeSnapshot } from "./retained-input.js";
import { retainXmlText } from "./retained-xml-text.js";

/** Resolve the initial Writer master page, its dimensions, margins and page-bounded header. */
export async function retainOdtHeader(contentXml: RetainedXml, stylesXml: RetainedXml, storage: PagedStorage, signal: AbortSignal, blocks: RetainedOfficeBlocks): Promise<void> {
  const content = new OfficeXml(contentXml, storage, signal), styles = new OfficeXml(stylesXml, storage, signal);
  await content.retain(); await styles.retain();
  const named = new SpanMap(storage, signal);
  const key = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    return range ? retainXmlText(storage, owner.xml.read(range), signal, false) : undefined;
  };
  let styleCount = 0;
  for (const owner of [styles, content]) for await (const style of owner.elements(0, owner.count, ["style"], true)) {
    const family = await owner.attribute(style, "family");
    if (!family || family.length !== 9) continue;
    let value = "";
    for await (const bytes of owner.xml.read(family)) value += new TextDecoder().decode(bytes);
    if (value !== "paragraph") continue;
    const name = await key(owner, style, "name");
    if (name) {
      await named.set(name, {position: style.first + (owner === content ? styles.count : 0), size: style.end + 1 - style.first});
      styleCount++;
    }
  }
  let selected: SofficeSnapshot | undefined;
  for await (const body of content.elements(0, content.count, ["text"])) {
    for await (const paragraph of content.elements(body.open + 1, body.end, ["p", "h"], true)) {
      let name = await key(content, paragraph, "style-name");
      for (let visited = 0; name; visited++) {
        signal.throwIfAborted();
        const span = await named.get(name);
        if (!span) break;
        if (visited >= styleCount) throw new Error("Invalid ODT paragraph style inheritance cycle");
        const owner = span.position >= styles.count ? content : styles;
        const first = span.position - (owner === content ? styles.count : 0);
        name = undefined;
        for await (const style of owner.elements(first, first + span.size, ["style"], true)) {
          selected = await key(owner, style, "master-page-name");
          if (!selected?.size) name = await key(owner, style, "parent-style-name");
          break;
        }
        if (selected?.size) break;
      }
      break;
    }
    break;
  }
  let master: OfficeElement | undefined;
  const masters = new SpanMap(storage, signal);
  for await (const element of styles.elements(0, styles.count, ["master-page"], true)) {
    master ??= element;
    const name = await key(styles, element, "name");
    if (name) await masters.set(name, {position: element.first, size: element.end + 1 - element.first});
  }
  if (selected?.size) {
    const span = await masters.get(selected);
    master = undefined;
    if (span) for await (const element of styles.elements(span.position, span.position + span.size, ["master-page"], true)) { master = element; break; }
  }
  if (!master) return;
  const margins = {top: 72 - 11, bottom: 54, left: 54, right: 54, header: 36, footer: 36};
  let hasMargins = false;
  const applyMargins = async (properties: OfficeElement) => {
    const read = async (name: string) => {
      const range = await styles.attribute(properties, name);
      if (!range) return undefined;
      if (range.length > 64) throw new Error("Invalid ODT page margin");
      let value = "";
      for await (const bytes of styles.xml.value(range, true)) value += new TextDecoder().decode(bytes);
      const points = odtLength(value);
      if (points < 0) throw new Error("Invalid ODT page margin");
      hasMargins = true;
      return points;
    };
    const all = await read("margin");
    for (const side of ["top", "bottom", "left", "right"] as const)
      margins[side] = await read("margin-" + side) ?? all ?? margins[side];
  };
  for await (const layout of styles.elements(0, styles.count, ["default-page-layout"], true))
    for await (const properties of styles.elements(layout.open + 1, layout.end, ["page-layout-properties"], true)) await applyMargins(properties);
  const layoutName = await key(styles, master, "page-layout-name");
  if (layoutName) {
    const layouts = new SpanMap(storage, signal);
    for await (const layout of styles.elements(0, styles.count, ["page-layout"], true)) {
      const name = await key(styles, layout, "name");
      if (name) await layouts.set(name, {position: layout.first, size: layout.end + 1 - layout.first});
    }
    const layout = await layouts.get(layoutName);
    if (layout) for await (const properties of styles.elements(layout.position, layout.position + layout.size, ["page-layout-properties"], true)) {
      await applyMargins(properties);
      for (const dimension of ["width", "height"] as const) {
        const range = await styles.attribute(properties, `page-${dimension}`);
        if (!range) continue;
        if (range.length > 64) throw new Error("Invalid ODT page dimension");
        let value = "";
        for await (const bytes of styles.xml.value(range, true)) value += new TextDecoder().decode(bytes);
        const factor = {in: 72, cm: 72 / 2.54, mm: 72 / 25.4, pt: 1, pc: 12}[value.slice(-2)];
        const points = Number(value.slice(0, -2)) * (factor ?? NaN);
        if (!Number.isFinite(points) || points <= 0) throw new Error("Invalid ODT page dimension");
        blocks.pageSize[dimension] = points;
      }
      break;
    }
  }
  if (hasMargins) blocks.stories = {header: [], footer: [], margins};
  for await (const header of styles.elements(master.open + 1, master.end, ["header"], true)) {
    const display = await styles.attribute(header, "display");
    if (display && display.length === 5) {
      let value = "";
      for await (const bytes of styles.xml.read(display)) value += new TextDecoder().decode(bytes);
      if (value === "false") return;
    }
    const story = new DocxStoryContent<SofficeSnapshot>(blocks.pageSize.width - margins.left - margins.right, blocks.pageSize.height);
    for await (const paragraph of styles.elements(header.open + 1, header.end, ["p", "h"], true)) {
      for (let index = paragraph.open + 1; index < paragraph.end; index++) {
        const token = await styles.token(index);
        if (token.kind === "text" || token.kind === "cdata") {
          const decoder = new TextDecoder();
          for await (const bytes of styles.xml.value(token.range, token.kind === "text")) story.add(decoder.decode(bytes, {stream: true}));
          story.add(decoder.decode());
        } else if (token.kind === "start-name") {
          const name = await styles.name(token.range);
          if (name === "line-break") story.endLine();
          if (name === "tab" || name === "s") story.add(" ");
        }
      }
      story.endLine();
    }
    blocks.stories = {header: story.parts, footer: [], margins};
    return;
  }
}
