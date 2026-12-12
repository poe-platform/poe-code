import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import type { DocBlock } from "./html.js";
import { odtImagePath, odtImagePlacement, odtGraphicMargins, type OdtImageMargins } from "./odt-image.js";

export function odtPdfBlocks(content: Uint8Array, resources: ReadonlyMap<string, Uint8Array>): DocBlock[] {
  const source = new TextDecoder().decode(content);
  // Preserve the older generated fragments that omit root namespace declarations.
  const root = parseXml(`<root xmlns:office="office" xmlns:text="text" xmlns:table="table" xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink">${source.startsWith("<?xml") ? source.slice(source.indexOf("?>") + 2) : source}</root>`), blocks: DocBlock[] = [];
  const attribute = (element: XmlElement, name: string) => element.attributes.find(item => item.localName === name)?.value;
  const styles = new Map<string, XmlElement>();
  const collect = (element: XmlElement) => {
    if ((element.localName === "style" || element.localName === "default-style") && attribute(element, "family") === "graphic") styles.set(attribute(element, "name") ?? "", element);
    for (const child of element.children) collect(child);
  };
  const commonStyles = resources.get("styles.xml");
  if (commonStyles) collect(parseXml(new TextDecoder().decode(commonStyles)));
  collect(root);
  const margins = (name: string | undefined): OdtImageMargins => {
    let result: OdtImageMargins = {}, remaining = styles.size + 1;
    while (name !== undefined) {
      if (!remaining--) throw new Error("Cyclic ODT graphic style inheritance");
      const style = styles.get(name);
      if (!style) break;
      const properties = style.children.find(child => child.localName === "graphic-properties");
      result = {...odtGraphicMargins(new Map(properties?.attributes.map(item => [item.localName, item.value]))), ...result};
      name = attribute(style, "parent-style-name");
    }
    const defaults = styles.get("")?.children.find(child => child.localName === "graphic-properties");
    return {...odtGraphicMargins(new Map(defaults?.attributes.map(item => [item.localName, item.value]))), ...result};
  };
  const frame = (element: XmlElement): DocBlock | undefined => {
    const image = element.children.find(child => child.localName === "image");
    if (!image) return;
    const imageBytes = resources.get(odtImagePath(attribute(image, "href")));
    if (!imageBytes?.length) throw new Error("Missing referenced ODT image");
    return {kind: "image", imageBytes, imageMargins: margins(attribute(element, "style-name")), ...odtImagePlacement(attribute(element, "width"), attribute(element, "height"), attribute(element, "anchor-type"), attribute(element, "x"), attribute(element, "y"))};
  };
  const visit = (element: XmlElement) => {
    if (element.localName === "presentation") {
      let slides = 0;
      for (const page of element.children) {
        if (page.localName !== "page" || attribute(page, "visibility") === "hidden") continue;
        if (slides++) blocks.push({kind: "pageBreak"});
        for (const child of page.children) visit(child);
      }
      if (!blocks.length) blocks.push({kind: "paragraph", text: ""});
      return;
    }
    if (element.localName === "notes") return;
    if (element.localName === "frame" && element.children.some(child => child.localName === "image")) { blocks.push(frame(element)!); return; }
    if (element.localName === "p" || element.localName === "h") {
      const firstBlock = blocks.length;
      let text = "", styles: NonNullable<DocBlock["styles"]> = [];
      const hasText = (element: XmlElement): boolean => element.localName !== "frame" && element.content.some(part => part.kind === "element" ? hasText(part) : (part.kind === "text" || part.kind === "cdata") && !!part.text.trim());
      const mixed = hasText(element);
      const flush = () => {
        const trim = text.length - text.trimStart().length;
        if (text.trim()) blocks.push({kind: element.localName === "h" ? "heading" : "paragraph", text: text.trim(), styles: styles.map(style => ({...style, start: style.start - trim, end: style.end - trim}))});
        text = ""; styles = [];
      };
      const inline = (element: XmlElement) => {
        for (const part of element.content) {
          if (part.kind === "element") {
            if (part.localName === "frame") {
              const image = frame(part);
              if (image && mixed && attribute(part, "anchor-type") === "as-char") {
                styles.push({start: text.length, end: text.length + 1, bold: false, italic: false,
                  image: {bytes: image.imageBytes!, width: image.width!, height: image.height!}});
                text += "\ufffc";
              } else { flush(); if (image) blocks.push(image); }
            }
            else inline(part);
          } else if (part.kind === "text" || part.kind === "cdata") text += part.text;
        }
      };
      inline(element); flush();
      for (let at = firstBlock; at + 1 < blocks.length; at++) {
        if (blocks[at]!.kind === "image" && !blocks[at]!.pagePosition && blocks[at + 1]!.kind === "image" && !blocks[at + 1]!.pagePosition) blocks[at]!.imageContinues = true;
      }
      return;
    }
    if (element.localName === "table") {
      const rows: string[][] = [];
      const text = (element: XmlElement): string => element.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" || part.kind === "cdata" ? part.text : "").join("");
      const row = (element: XmlElement) => {
        if (element.localName === "table-row") {
          const cells = element.children.filter(child => child.localName === "table-cell").map(cell => text(cell).trim());
          if (cells.length) rows.push(cells);
        } else for (const child of element.children) row(child);
      };
      row(element);
      if (rows.length) blocks.push({kind: "table", rows});
      return;
    }
    for (const child of element.children) visit(child);
  };
  visit(root);
  return blocks.length ? blocks : [{kind: "paragraph", text: root.text.trim()}];
}
