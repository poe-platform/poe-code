import {IntegerTable, type PagedStorage} from "@poe-code/safe-fs/storage";
import type {RetainedXml} from "@poe-code/office-xml";
import {OfficeXml, SpanMap, type OfficeElement} from "./retained-office-xml.js";
import type {OdtDocxParts} from "./retained-odt-docx-parts.js";
import {retainXmlText} from "./retained-xml-text.js";
import {odtLength} from "./odt-length.js";
import {escapeHtmlText} from "./html.js";

/** Retain frame wrappers only; nested paragraphs use the ordinary streaming writer. */
export async function retainOdtDocxTextFrames(xml: RetainedXml, stylesXml: RetainedXml | undefined, storage: PagedStorage, signal: AbortSignal, parts: OdtDocxParts) {
  const content = new OfficeXml(xml, storage, signal), styles = stylesXml ? new OfficeXml(stylesXml, storage, signal) : undefined;
  await content.retain();
  if (styles) await styles.retain();
  const named = new SpanMap(storage, signal), frames = new IntegerTable(storage), offset = styles?.count ?? 0;
  let styleCount = 0;
  const value = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    if (!range) return undefined;
    if (range.length > 4096) throw new Error("Invalid ODT text frame attribute");
    let result = "";
    const decoder = new TextDecoder();
    for await (const bytes of owner.xml.value(range, true)) result += decoder.decode(bytes, {stream: true});
    return result + decoder.decode();
  };
  const key = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    return range ? retainXmlText(storage, owner.xml.read(range), signal, false) : undefined;
  };
  for (const owner of [styles, content]) if (owner) {
    for await (const style of owner.elements(0, owner.count, ["style"], true)) {
      if (await value(owner, style, "family") !== "graphic") continue;
      const name = await key(owner, style, "name");
      if (name) {await named.set(name, {position: style.first + (owner === content ? offset : 0), size: style.end + 1 - style.first}); styleCount++;}
    }
  }
  for await (const frame of content.elements(0, content.count, ["frame"], true)) {
    let textBox = false;
    for await (const box of content.elements(frame.open + 1, frame.end, ["text-box"], true)) {textBox = Boolean(box); break;}
    if (!textBox) continue;
    const properties = new Map<string, string>();
    let name = await key(content, frame, "style-name");
    for (let visited = 0; name; visited++) {
      signal.throwIfAborted();
      const span = await named.get(name);
      if (!span) break;
      if (visited >= styleCount) throw new Error("Invalid ODT text frame style inheritance cycle");
      const owner = span.position >= offset ? content : styles!, first = span.position - (owner === content ? offset : 0);
      name = undefined;
      for await (const style of owner.elements(first, first + span.size, ["style"], true)) {
        for await (const graphic of owner.elements(style.open + 1, style.end, ["graphic-properties"], true)) {
          for (const property of ["horizontal-rel", "vertical-rel", "horizontal-pos", "vertical-pos", "wrap", "run-through", "padding", "padding-left", "padding-right", "padding-top", "padding-bottom"]) {
            const direct = await value(owner, graphic, property);
            if (direct !== undefined && !properties.has(property)) properties.set(property, direct);
          }
        }
        name = await key(owner, style, "parent-style-name");
      }
    }
    const emu = (length: string | undefined, positive = false) => {
      const points = odtLength(length), number = Math.round(points * 12700);
      if (!Number.isSafeInteger(number) || Math.abs(number) > 2147483647 || positive && number <= 0) throw new Error("Invalid ODT text frame dimensions or position");
      return number;
    };
    const width = emu(await value(content, frame, "width"), true), height = emu(await value(content, frame, "height"), true);
    const anchor = await value(content, frame, "anchor-type") ?? "paragraph", inline = anchor === "as-char";
    if (!["as-char", "page", "paragraph", "char"].includes(anchor)) throw new Error("Unsupported ODT text frame anchor");
    const id = ++parts.drawingCount, label = escapeHtmlText(await value(content, frame, "name") ?? `Text Frame ${id}`);
    const tag = inline ? "inline" : "anchor";
    let opening = `<w:r><w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wp:${tag} distT="0" distB="0" distL="0" distR="0"${inline ? "" : ` simplePos="0" relativeHeight="${id}" behindDoc="${properties.get("run-through") === "background" ? 1 : 0}" locked="0" layoutInCell="0" allowOverlap="1"`}>`;
    if (!inline) {
      opening += '<wp:simplePos x="0" y="0"/>';
      for (const axis of ["H", "V"] as const) {
        const horizontal = axis === "H", direction = horizontal ? "horizontal" : "vertical";
        const relative = properties.get(`${direction}-rel`) ?? (anchor === "page" ? "page" : "paragraph");
        const relativeFrom = relative === "page-content" ? "margin" : relative === "paragraph" || relative === "paragraph-content" ? horizontal ? "column" : "paragraph" : relative === "char" ? horizontal ? "character" : "line" : "page";
        const alignment = properties.get(`${direction}-pos`);
        const align = alignment === "center" ? "center" : horizontal && ["left", "right"].includes(alignment ?? "") ? alignment : !horizontal && ["top", "bottom"].includes(alignment ?? "") ? alignment : undefined;
        opening += `<wp:position${axis} relativeFrom="${relativeFrom}">${align ? `<wp:align>${align}</wp:align>` : `<wp:posOffset>${emu(await value(content, frame, horizontal ? "x" : "y") ?? "0pt")}</wp:posOffset>`}</wp:position${axis}>`;
      }
    }
    opening += `<wp:extent cx="${width}" cy="${height}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>`;
    if (!inline) opening += properties.get("wrap") === "none" ? "<wp:wrapTopAndBottom/>" : properties.get("wrap") === "run-through" ? "<wp:wrapNone/>" : '<wp:wrapSquare wrapText="bothSides"/>';
    opening += `<wp:docPr id="${id}" name="${label}"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${width}" cy="${height}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln w="0"><a:noFill/></a:ln></wps:spPr><wps:txbx><w:txbxContent>`;
    let closing = '</w:txbxContent></wps:txbx><wps:bodyPr wrap="square" anchor="t"';
    for (const [side, attribute] of [["left", "lIns"], ["right", "rIns"], ["top", "tIns"], ["bottom", "bIns"]]) {
      const padding = emu(properties.get(`padding-${side}`) ?? properties.get("padding") ?? "0pt");
      if (padding < 0) throw new Error("Invalid ODT text frame padding");
      closing += ` ${attribute}="${padding}"`;
    }
    closing += `><a:noAutofit/></wps:bodyPr></wps:wsp></a:graphicData></a:graphic></wp:${tag}></w:drawing></w:r>`;
    for (const [index, markup] of [opening, closing].entries()) {
      const bytes = new TextEncoder().encode(markup), at = BigInt(frame.name.start * 4 + index * 2);
      await frames.set(at, BigInt(await storage.append(bytes)));
      await frames.set(at + 1n, BigInt(bytes.length));
    }
  }
  return frames;
}
