import type {XmlElement} from "@poe-code/safe-fs/xml";
import {docxTextAlignments, type DocxTextAlignment} from "./docx-text-alignment.js";

/** Resolve paragraph vertical alignment without confusing explicit auto with inheritance. */
export function odtTextAlignment(element: XmlElement, styles: ReadonlyMap<string, XmlElement>): DocxTextAlignment | undefined {
  const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;
  let name = attribute(element, "style-name") ?? "", remaining = styles.size + 1;
  let alignment: DocxTextAlignment | undefined;
  while (true) {
    if (!remaining--) throw new Error("Invalid ODT paragraph style inheritance cycle");
    const style = styles.get(`paragraph:${name}`);
    const vertical = attribute(style?.children.find(n => n.localName === "paragraph-properties"), "vertical-align");
    alignment ??= docxTextAlignments.find(value => value === (vertical === "middle" ? "center" : vertical));
    if (!name) return alignment;
    name = attribute(style, "parent-style-name") ?? "";
  }
}
