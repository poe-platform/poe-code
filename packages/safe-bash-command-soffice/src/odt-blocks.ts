import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import type { DocBlock } from "./html.js";
import { odtImagePath, odtImagePlacement } from "./odt-image.js";

export function odtPdfBlocks(content: Uint8Array, resources: ReadonlyMap<string, Uint8Array>): DocBlock[] {
  const source = new TextDecoder().decode(content);
  // Preserve the older generated fragments that omit root namespace declarations.
  const root = parseXml(`<root xmlns:office="office" xmlns:text="text" xmlns:table="table" xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink">${source.startsWith("<?xml") ? source.slice(source.indexOf("?>") + 2) : source}</root>`), blocks: DocBlock[] = [];
  const attribute = (element: XmlElement, name: string) => element.attributes.find(item => item.localName === name)?.value;
  const frame = (element: XmlElement) => {
    const image = element.children.find(child => child.localName === "image");
    if (!image) return;
    const imageBytes = resources.get(odtImagePath(attribute(image, "href")));
    if (!imageBytes?.length) throw new Error("Missing referenced ODT image");
    blocks.push({kind: "image", imageBytes, ...odtImagePlacement(attribute(element, "width"), attribute(element, "height"), attribute(element, "anchor-type"), attribute(element, "x"), attribute(element, "y"))});
  };
  const visit = (element: XmlElement) => {
    if (element.localName === "frame") { frame(element); return; }
    if (element.localName === "p" || element.localName === "h") {
      let text = "";
      const flush = () => {
        if (text.trim()) blocks.push({kind: element.localName === "h" ? "heading" : "paragraph", text: text.trim()});
        text = "";
      };
      const inline = (element: XmlElement) => {
        for (const part of element.content) {
          if (part.kind === "element") {
            if (part.localName === "frame") { flush(); frame(part); }
            else inline(part);
          } else if (part.kind === "text" || part.kind === "cdata") text += part.text;
        }
      };
      inline(element); flush(); return;
    }
    if (element.localName === "table") {
      const rows: string[][] = [];
      const row = (element: XmlElement) => {
        if (element.localName === "table-row") {
          const cells = element.children.filter(child => child.localName === "table-cell").map(cell => cell.text.trim());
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
