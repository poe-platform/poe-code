import {odtPageField} from "./odt-page-field.js";
import {docxPageNumberFormats} from "./docx-page-size.js";
import { retainOdtSpacing } from "./retained-odt-spacing.js";
import { odfBorders } from "./odp-cell-borders.js";
import { retainOdtParagraphProperties } from "./retained-odt-paragraph-properties.js";
import { retainOdfPageLayouts } from "./retained-odf-page-layout.js";
import {odtLength} from "./odt-length.js";
import type { RetainedXml } from "@poe-code/office-xml";
import type { PagedStorage } from "@poe-code/safe-fs/storage";
import { yieldTurn } from "safe-bash-contracts/yield";
import { DocxStoryContent, type DocxStories } from "./docx-stories.js";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import type { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import type { SofficeSnapshot } from "./retained-input.js";
import { retainOdtFonts } from "./retained-odt-fonts.js";
import { retainOdtFamilies } from "./retained-odt-families.js";
import { retainOdtColors } from "./retained-odt-colors.js";
import { docxFontFamilies } from "./docx-run-font.js";
import { retainXmlText } from "./retained-xml-text.js";
import type { retainOdtDocxTableWidths } from "./retained-odt-docx-table-widths.js";
import { DocxStoryTable } from "./docx-story-table.js";
import { odtImagePath, odtImagePlacement } from "./odt-image.js";

/** Resolve the initial Writer master page, its dimensions, margins and page-bounded header and footer. */
export async function retainOdtHeader(contentXml: RetainedXml, stylesXml: RetainedXml, storage: PagedStorage, signal: AbortSignal, blocks: Pick<RetainedOfficeBlocks, "pageSize" | "odtPageDimensions" | "stories" | "pageBackground" | "pageBorders">, resources: SpanMap, tables?: Awaited<ReturnType<typeof retainOdtDocxTableWidths>>): Promise<DocxStories["margins"] | undefined> {
  const content = new OfficeXml(contentXml, storage, signal), styles = new OfficeXml(stylesXml, storage, signal);
  await content.retain();
  for await (const ignoredPresentation of content.elements(0, content.count, ["presentation"], true)) return;
  await styles.retain();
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
  const pageLayout = await (await retainOdfPageLayouts(styles, storage, signal))(selected);
  if (!pageLayout) return;
  const {master, properties, size, layout} = pageLayout;
  // Writer imports page dimensions as integer hundredths of a millimetre.
  for (const dimension of ["width", "height"] as const)
    if (size[dimension] !== undefined) size[dimension] = Math.round(size[dimension] * 2540 / 72) * 72 / 2540;
  Object.assign(blocks.pageSize, size);
  blocks.odtPageDimensions = {width: blocks.pageSize.width, height: blocks.pageSize.height};
  if (properties) {
    const format = await styles.attribute(properties, "num-format");
    if (format) {
      let value = "";
      if (format.length <= 16) for await (const bytes of styles.xml.value(format, true)) value += new TextDecoder().decode(bytes);
      blocks.pageSize.pageNumberFormat = docxPageNumberFormats[Math.max(0, ["1", "i", "I", "a", "A"].indexOf(value))]!;
    }
    const range = await styles.attribute(properties, "background-color");
    if (range && range.length <= 32) {
      let color = "";
      for await (const bytes of styles.xml.value(range, true)) color += new TextDecoder().decode(bytes);
      if (color.length === 7 && color[0] === "#" && Array.from(color.slice(1)).every(char => "0123456789abcdefABCDEF".includes(char)))
        blocks.pageBackground = color.slice(1);
    }
  }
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
      // XML_TYPE_MEASURE imports MM100 before Writer stores page margins in twips.
      return Math.round(Math.round(points * 2540 / 72) * 1440 / 2540) / 20;
    };
    const all = await read("margin");
    for (const side of ["top", "bottom", "left", "right"] as const)
      margins[side] = await read("margin-" + side) ?? all ?? margins[side];
  };
  for await (const layout of styles.elements(0, styles.count, ["default-page-layout"], true))
    for await (const properties of styles.elements(layout.open + 1, layout.end, ["page-layout-properties"], true)) await applyMargins(properties);
  if (properties) await applyMargins(properties);
  if (properties) {
    const attributes = new Map<string, string>();
    for (const name of ["border", "padding", ...["top", "bottom", "left", "right"].flatMap(side => [`border-${side}`, `padding-${side}`])]) {
      const range = await styles.attribute(properties, name);
      if (!range) continue;
      if (range.length > 128) throw new Error("Invalid ODT page border or padding");
      let value = "";
      for await (const bytes of styles.xml.value(range, true)) value += new TextDecoder().decode(bytes);
      attributes.set(name, value);
    }
    const borders = odfBorders(attributes, "page");
    const bounds = {top: margins.top, bottom: margins.bottom, left: margins.left, right: margins.right};
    for (const side of ["top", "bottom", "left", "right"] as const) {
      const border = borders[side];
      const padding = odtLength(attributes.get(`padding-${side}`) ?? attributes.get("padding") ?? "0pt");
      if (padding < 0) throw new Error("Invalid ODT page border padding");
      if (border) {
        blocks.pageBorders ??= {bounds};
        blocks.pageBorders[side] = {width: border.width, color: border.color, space: bounds[side]};
      }
      margins[side] += (border?.width ?? 0) + padding;
      if (border || padding) hasMargins = true;
    }
  }
  // ODT footers end at the page's print-area bottom, unlike DOCX's separate footer offset.
  margins.footer = margins.bottom;
  if (hasMargins) blocks.stories = {header: [], footer: [], margins};
  if (properties) for await (const columns of styles.elements(properties.open + 1, properties.end, ["columns"], true)) {
    const read = async (name: string) => {
      const range = await styles.attribute(columns, name);
      if (!range) return undefined;
      if (range.length > 64) throw new Error("Invalid ODT page columns");
      let value = "";
      for await (const bytes of styles.xml.value(range, true)) value += new TextDecoder().decode(bytes);
      return value;
    };
    const count = Number(await read("column-count") ?? 1);
    const gap = odtLength(await read("column-gap") ?? "0pt");
    if (!Number.isSafeInteger(count) || count < 1 || count > 32767 || gap < 0)
      throw new Error("Invalid ODT page columns");
    if (count > 1) {
      blocks.stories ??= {header: [], footer: [], margins};
      blocks.stories.columnCount = count;
      blocks.stories.columnGap = gap;
    }
    break;
  }
  // SwXPageStyle enables footers with a 5 mm minimum, rounded to integer twips.
  let headerMinHeight: number | undefined, headerBottomSpacing: number | undefined, footerTopSpacing: number | undefined, footerMinHeight = Math.round(5 * 72 / 25.4 * 20) / 20;
  const applyStoryHeights = async (start: number, end: number) => {
    for await (const story of styles.elements(start, end, ["header-style", "footer-style"], true))
      for await (const properties of styles.elements(story.open + 1, story.end, ["header-footer-properties"], true)) {
        const kind = await styles.name(story.name) === "header-style" ? "header" : "footer";
        for (const name of kind === "header" ? ["min-height", "margin-bottom"] : ["min-height", "margin-top"]) {
          const range = await styles.attribute(properties, name);
          if (!range) continue;
          if (range.length > 64) throw new Error(`Invalid ODT ${kind} ${name}`);
          let value = "";
          for await (const bytes of styles.xml.value(range, true)) value += new TextDecoder().decode(bytes);
          const height = odtLength(value);
          if (height < 0) throw new Error(`Invalid ODT ${kind} ${name}`);
          if (name === "margin-bottom") headerBottomSpacing = Math.round(height * 20) / 20;
          else if (name === "margin-top") footerTopSpacing = Math.round(height * 20) / 20;
          else if (kind === "header") headerMinHeight = Math.round(height * 20) / 20;
          else footerMinHeight = Math.round(height * 20) / 20;
        }
      }
  };
  for await (const defaults of styles.elements(0, styles.count, ["default-page-layout"], true))
    await applyStoryHeights(defaults.open + 1, defaults.end);
  if (layout) await applyStoryHeights(layout.position, layout.position + layout.size);
  const families = await retainOdtFamilies(styles, undefined, storage, signal);
  const colors = await retainOdtColors(styles, undefined, storage, signal);
  const paragraphProperties = await retainOdtParagraphProperties(content, styles, storage, signal);
  const spacing = await retainOdtSpacing(content, styles, storage, signal);
  const font = await retainOdtFonts(content, styles, storage, signal);
  for await (const element of styles.elements(master.open + 1, master.end, ["header", "footer"], true)) {
    const kind = await styles.name(element.name) === "header" ? "header" : "footer";
    const display = await styles.attribute(element, "display");
    if (display && display.length === 5) {
      let value = "";
      for await (const bytes of styles.xml.read(display)) value += new TextDecoder().decode(bytes);
      if (value === "false") continue;
    }
    // An active ODT header starts at the selected page's print-area top.
    if (kind === "header") margins.header = margins.top;
    const width = blocks.pageSize.width - margins.left - margins.right;
    const story = new DocxStoryContent<SofficeSnapshot>(width, blocks.pageSize.height);
    const readParagraph = async (paragraph: OfficeElement, story: DocxStoryContent<SofficeSnapshot>) => {
      const {alignment, indent} = await paragraphProperties(paragraph, styles);
      const {before, after, lineSpacing} = await spacing(paragraph, styles);
      const resolved = await font(paragraph, "paragraph", undefined, styles);
      const sourceFontFamily = resolved.face ? new TextDecoder().decode(await storage.read(resolved.face.position, resolved.face.size)) : undefined;
      story.parts.push({...(before === undefined ? {} : {before}), ...(after === undefined ? {} : {after}), ...(lineSpacing ? {lineSpacing} : {}), paragraphFont: {size: resolved.size ?? 12, bold: !!resolved.bold, italic: !!resolved.italic, ...(sourceFontFamily ? {sourceFontFamily} : {})}, alignment: alignment === "center" || alignment === "right" ? alignment : "left", leftIndent: indent.left, rightIndent: indent.right, firstLineIndent: indent.firstLine});
      let smallCaps = Boolean(resolved.smallCaps), hidden = Boolean(resolved.hidden), size = resolved.size ?? 12, bold = Boolean(resolved.bold), italic = Boolean(resolved.italic), underline = resolved.underline ?? false, strike: boolean | "double" = resolved.strike === "double" ? "double" : Boolean(resolved.strike);
      let scope = -1;
      let odtPaintPortion: number | undefined;
      let storyHref: SofficeSnapshot | undefined, hyperlinkEnd = -1;
      for (let index = paragraph.open + 1; index < paragraph.end; index++) {
        if (index >= hyperlinkEnd) storyHref = undefined;
        const token = await styles.token(index);
        const color = await colors.get(BigInt(index));
        // Writer uses a Latin serif default when no family is authored or inherited.
        const style = {storyHref, ...(odtPaintPortion === undefined ? {} : {odtPaintPortion}), size, bold, italic, underline, strike, smallCaps, color: color ? (Number(color) - 1).toString(16).padStart(6, "0") : undefined, fontFamily: docxFontFamilies[Number(await families.get(BigInt(index))) - 1] ?? "Times-Roman" as const};
        if (token.kind === "text" || token.kind === "cdata") {
          if (hidden) continue;
          const decoder = new TextDecoder();
          for await (const bytes of styles.xml.value(token.range, token.kind === "text")) story.add(decoder.decode(bytes, {stream: true}), style);
          story.add(decoder.decode(), style);
        } else if (token.kind === "start-name") {
          const name = await styles.name(token.range), first = index;
          if (name === "frame") {
            for await (const frame of styles.elements(first, paragraph.end, [name], true)) {
              for await (const image of styles.elements(frame.open + 1, frame.end, ["image"], true)) {
                index = frame.end;
                if (hidden) break;
                const attribute = async (element: OfficeElement, name: string, maximum = 64) => {
                  const range = await styles.attribute(element, name);
                  if (!range) return undefined;
                  if (range.length > maximum) throw new Error("Invalid ODT image attribute");
                  let value = "";
                  for await (const bytes of styles.xml.value(range, true)) value += new TextDecoder().decode(bytes);
                  return value;
                };
                const path = new TextEncoder().encode(odtImagePath(await attribute(image, "href", 4096)));
                const resource = await resources.get({position: await storage.append(path), size: path.length});
                if (!resource?.size) throw new Error("Missing referenced ODT image");
                const placement = odtImagePlacement(await attribute(frame, "width"), await attribute(frame, "height"), await attribute(frame, "anchor-type"), await attribute(frame, "x"), await attribute(frame, "y"));
                if (placement.pagePosition) throw new Error("Unsupported ODT header/footer positioned image");
                story.addImage(resource, placement.width, placement.height);
                // Alternate representations belong to the same frame.
                break;
              }
              break;
            }
            if (index !== first) continue;
          }
          if (name === "a") for await (const link of styles.elements(first, paragraph.end, [name], true)) {
            const href = await styles.attribute(link, "href");
            if (href && link.open < link.end) {
              const position = storage.allocate(0);
              let size = 0;
              for await (const bytes of styles.xml.value(href, true)) {
                signal.throwIfAborted();
                await storage.append(bytes); size += bytes.length;
              }
              // Internal bookmark anchors are handled separately from external links.
              if (size && (await storage.read(position, 1))[0] !== 35) storyHref = {position, size};
              hyperlinkEnd = link.end;
            }
            break;
          }
          if (name === "chapter") {
            for await (const field of styles.elements(first, paragraph.end, [name], true)) {
              const read = async (attribute: string) => {
                const range = await styles.attribute(field, attribute);
                if (!range || range.length > 16) return "";
                let value = "";
                for await (const bytes of styles.xml.value(range, true)) value += new TextDecoder().decode(bytes);
                return value;
              };
              const level = Number(await read("outline-level"));
              if (await read("display") === "name" && Number.isInteger(level) && level >= 1 && level <= 9) {
                if (!hidden) {
                  const fieldStyle = {...style, chapterLevel: level};
                  const decoder = new TextDecoder();
                  let text = "";
                  for (let at = field.open + 1; at < field.end; at++) {
                    const token = await styles.token(at);
                    if (token.kind !== "text" && token.kind !== "cdata") continue;
                    if (!text) {
                      const color = await colors.get(BigInt(at));
                      fieldStyle.color = color ? (Number(color) - 1).toString(16).padStart(6, "0") : undefined;
                      fieldStyle.fontFamily = docxFontFamilies[Number(await families.get(BigInt(at))) - 1] ?? "Times-Roman";
                    }
                    for await (const bytes of styles.xml.value(token.range, token.kind === "text")) {
                      text += decoder.decode(bytes, {stream: true});
                      if (text.length > 65536) throw new Error("ODT story chapter cache exceeds limit");
                    }
                  }
                  text += decoder.decode();
                  story.parts.push({text: "", ...fieldStyle});
                  story.add(text, fieldStyle);
                }
                index = field.end;
              }
              break;
            }
            if (index !== first) continue;
          }
          if (name === "page-number" || name === "page-count") {
            for await (const field of styles.elements(first, paragraph.end, [name], true)) {
              if (!hidden) {
                const attribute = async (name: string) => {
                  const range = await styles.attribute(field, name);
                  if (!range) return undefined;
                  if (range.length > 64) throw new Error("Invalid ODT page field attribute");
                  let value = "";
                  for await (const bytes of styles.xml.value(range, true)) value += new TextDecoder().decode(bytes);
                  return value;
                };
                const format = await attribute("num-format");
                story.simple(name === "page-count" ? "NUMPAGES" : "PAGE", {size, bold, italic, underline, strike, smallCaps, color: style.color, fontFamily: style.fontFamily});
                Object.assign(story.parts.at(-1)!, {
                  ...(name === "page-count" && format === undefined ? {numberFormat: "section" as const} : {}),
                  ...(format === undefined ? {} : {pageFieldFormat: docxPageNumberFormats[Math.max(0, ["1", "i", "I", "a", "A"].indexOf(format))]}),
                  odtPageField: name === "page-number" ? odtPageField(await attribute("page-adjust"), await attribute("select-page")) : undefined});
              }
              index = field.end;
              break;
            }
            continue;
          }
          while (++index < paragraph.end && (await styles.token(index)).kind !== "start-end") { /* Opening attributes. */ }
          // Writer's XMLImpSpanContext_Impl retains empty character-style hints.
          // A self-closing token has no end-name: split paint without entering a scope.
          const resolved = (name === "span" || name === "a") ? await font({name: token.range, first, open: index, end: index, body: {start: 0, length: 0}}, "text", {hidden, smallCaps, size, bold, underline: name === "a" ? true : underline, italic, strike}, styles) : undefined;
          const boundary = kind === "footer" && resolved?.hasStyle;
          if (boundary) odtPaintPortion = first;
          if (!(await styles.token(index)).empty) {
            const saved = new DataView(new ArrayBuffer(20));
            saved.setFloat64(0, scope); saved.setFloat64(8, size); saved.setUint8(16, Number(bold)); saved.setUint8(17, Number(underline)); saved.setUint8(18, Number(italic)); saved.setUint8(19, (strike === "double" ? 8 : Number(strike)) | (hidden ? 2 : 0) | (boundary ? 4 : 0) | (smallCaps ? 16 : 0));
            scope = storage.allocate(0);
            await storage.append(new Uint8Array(saved.buffer));
            if (resolved) {
              smallCaps = Boolean(resolved.smallCaps); hidden = Boolean(resolved.hidden); size = resolved.size ?? size; bold = Boolean(resolved.bold); underline = resolved.underline ?? false; italic = Boolean(resolved.italic); strike = resolved.strike === "double" ? "double" : Boolean(resolved.strike);
            }
          }
          if (!hidden && name === "line-break") story.add("\n", style);
          if (!hidden && name === "tab") story.add("\t", style);
          if (!hidden && name === "s") {
            const range = await styles.attribute({name: token.range, first, open: index, end: index, body: {start: 0, length: 0}}, "c");
            let count = 1;
            if (range) {
              if (range.length > 32) throw new Error("Invalid ODT space count");
              let value = "";
              for await (const bytes of styles.xml.value(range, true)) value += new TextDecoder().decode(bytes);
              count = Number(value);
              if (!Number.isSafeInteger(count) || count < 1) throw new Error("Invalid ODT space count");
            }
            // Charge expanded text to retained storage, just like body spaces.
            const position = storage.allocate(count);
            const buffer = new Uint8Array(Math.min(count, 16384)).fill(32);
            for (let offset = 0; offset < count; offset += buffer.length) {
              await yieldTurn(signal);
              const chunk = buffer.subarray(0, Math.min(buffer.length, count - offset));
              await storage.write(position + offset, chunk);
              story.add(" ".repeat(chunk.length), style);
            }
          }
        } else if (token.kind === "end-name" && scope >= 0) {
          const bytes = await storage.read(scope, 20), saved = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          scope = saved.getFloat64(0); size = saved.getFloat64(8); bold = Boolean(saved.getUint8(16)); underline = saved.getUint8(17) > 1 ? saved.getUint8(17) : Boolean(saved.getUint8(17)); italic = Boolean(saved.getUint8(18)); strike = saved.getUint8(19) & 8 ? "double" : Boolean(saved.getUint8(19) & 1); hidden = Boolean(saved.getUint8(19) & 2); smallCaps = Boolean(saved.getUint8(19) & 16);
          if (saved.getUint8(19) & 4) odtPaintPortion = index;
        }
      }
      story.endLine();
    };
    for await (const block of styles.elements(element.open + 1, element.end, tables ? ["p", "h", "table"] : ["p", "h"], true)) {
      if (await styles.name(block.name) !== "table") { await readParagraph(block, story); continue; }
      const table = new DocxStoryTable(story, width, blocks.pageSize.height);
      table.open("tbl");
      let first = true;
      for await (const row of styles.elements(block.open + 1, block.end, ["table-row"], true)) {
        // The shared story grid owns ordinary cells; nested and merged tables
        // remain outside this bounded representation.
        const cells: {element: OfficeElement; width: number}[] = [];
        for await (const cell of styles.elements(row.open + 1, row.end, ["table-cell", "covered-table-cell"], true)) {
          const key = BigInt(cell.name.start);
          if (await styles.name(cell.name) === "covered-table-cell" || await tables!.spans.get(key) || await tables!.merges.get(key))
            throw new Error("Unsupported merged ODT header/footer table");
          const repeat = Number(await tables!.repeats.get(key) ?? 1n);
          if (cells.length + repeat > 63) throw new Error("Unsupported ODT header/footer table grid");
          for (let occurrence = 0; occurrence < repeat; occurrence++)
            cells.push({element: cell, width: Number(await tables!.cells.get(BigInt(cell.name.start * 64 + occurrence)) ?? 0n)});
        }
        for (const [index, cell] of cells.entries())
          cell.width ||= Math.round(width * 20 * (index + 1) / cells.length) - Math.round(width * 20 * index / cells.length);
        if (first) {
          table.open("tblW", String(cells.reduce((sum, cell) => sum + cell.width, 0)), "dxa");
          table.open("tblGrid");
          for (const cell of cells) table.open("gridCol", String(cell.width));
          table.close("tblGrid");
          first = false;
        }
        table.open("tr");
        for (const cell of cells) {
          table.open("tc");
          table.open("tcW", String(cell.width), "dxa");
          for await (const paragraph of styles.elements(cell.element.open + 1, cell.element.end, ["p", "h", "table"], true)) {
            if (await styles.name(paragraph.name) === "table") throw new Error("Unsupported nested ODT header/footer table");
            await readParagraph(paragraph, table.cell!);
          }
          if (!table.cell!.parts.length) table.cell!.endLine();
          table.close("tc");
        }
        table.close("tr");
      }
      table.close("tbl");
    }
    blocks.stories ??= {header: [], footer: [], margins};
    blocks.stories[kind] = story.parts;
    if (kind === "header") blocks.stories.headerFontMetrics = true;
    if (kind === "header" && headerMinHeight !== undefined) blocks.stories.headerMinHeight = headerMinHeight;
    if (kind === "header") blocks.stories.headerBottomSpacing = headerBottomSpacing ?? 0;
    if (kind === "footer") blocks.stories.footerMinHeight = footerMinHeight;
    if (kind === "footer" && footerTopSpacing !== undefined) blocks.stories.footerTopSpacing = footerTopSpacing;
  }
  return hasMargins ? margins : undefined;
}
