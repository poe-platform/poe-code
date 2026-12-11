import type { XmlElement } from "@poe-code/safe-fs/xml";
import { docxShading } from "./docx-shading.js";

export function docxTableShading(styles: XmlElement | undefined) {
  const child = (node: XmlElement | undefined, name: string) => node?.children.find(entry => entry.localName === name);
  const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(entry => entry.localName === name)?.value;
  const definitions = new Map<string, XmlElement>();
  let fallback: XmlElement | undefined;
  for (const style of styles?.children ?? []) {
    if (style.localName !== "style" || attribute(style, "type") !== "table") continue;
    const id = attribute(style, "styleId");
    if (id !== undefined) definitions.set(id, style);
    if (["1", "true", "on"].includes(attribute(style, "default") ?? "")) fallback = style;
  }
  return (table: XmlElement): string | undefined => {
    let style = definitions.get(attribute(child(child(table, "tblPr"), "tblStyle"), "val") ?? "") ?? fallback;
    for (let visited = 0; style; visited++) {
      if (visited >= definitions.size) throw new Error("Invalid DOCX style inheritance cycle");
      const shading = child(child(style, "tcPr"), "shd");
      if (shading) return docxShading(attribute(shading, "val"), attribute(shading, "fill"), attribute(shading, "color"),
        ["themeFill", "themeFillTint", "themeFillShade", "themeColor", "themeTint", "themeShade"].some(name => attribute(shading, name) !== undefined), "cell");
      style = definitions.get(attribute(child(style, "basedOn"), "val") ?? "");
    }
    return undefined;
  };
}
