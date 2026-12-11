import type { XmlElement } from "@poe-code/safe-fs/xml";
import { docxTableIndent } from "./docx-table-indent.js";
import { docxShading } from "./docx-shading.js";

export function docxTableProperties(styles: XmlElement | undefined) {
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
  return (table: XmlElement) => {
    const properties = child(table, "tblPr");
    let indentation = child(properties, "tblInd"), alignment = attribute(child(properties, "jc"), "val");
    let fill: string | undefined, resolvedFill = false;
    let style = definitions.get(attribute(child(child(table, "tblPr"), "tblStyle"), "val") ?? "") ?? fallback;
    for (let visited = 0; style; visited++) {
      if (visited >= definitions.size) throw new Error("Invalid DOCX style inheritance cycle");
      const shading = child(child(style, "tcPr"), "shd");
      if (!resolvedFill && shading) { fill = docxShading(attribute(shading, "val"), attribute(shading, "fill"), attribute(shading, "color"),
        ["themeFill", "themeFillTint", "themeFillShade", "themeColor", "themeTint", "themeShade"].some(name => attribute(shading, name) !== undefined), "cell"); resolvedFill = true; }
      indentation ??= child(child(style, "tblPr"), "tblInd");
      alignment ??= attribute(child(child(style, "tblPr"), "jc"), "val");
      if (resolvedFill && indentation && alignment !== undefined) break;
      style = definitions.get(attribute(child(style, "basedOn"), "val") ?? "");
    }
    return {fill, indent: alignment === "center" || alignment === "right" || alignment === "end" ? 0 : docxTableIndent(attribute(indentation, "w"), attribute(indentation, "type"))};
  };
}
