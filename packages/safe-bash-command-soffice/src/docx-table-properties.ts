import type { XmlElement } from "@poe-code/safe-fs/xml";
import { docxTableIndent } from "./docx-table-indent.js";
import { docxCellMargin } from "./docx-cell-lines.js";
import { docxTableBorder, docxTableEdges, type DocxTableBorders } from "./docx-table-borders.js";
import { docxShading } from "./docx-shading.js";

export function docxTableProperties(styles: XmlElement | undefined, compatibilityMode = 0) {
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
    let margin = child(child(properties, "tblCellMar"), "start") ?? child(child(properties, "tblCellMar"), "left");
    let right = child(child(properties, "tblCellMar"), "end") ?? child(child(properties, "tblCellMar"), "right");
    let border = child(child(properties, "tblBorders"), "start") ?? child(child(properties, "tblBorders"), "left");
    let top = child(child(properties, "tblCellMar"), "top"), bottom = child(child(properties, "tblCellMar"), "bottom");
    const borders: DocxTableBorders = {};
    const resolveBorders = (properties: XmlElement | undefined) => {
      for (const edge of docxTableEdges) {
        if (Object.hasOwn(borders, edge)) continue;
        const property = child(child(properties, "tblBorders"), edge);
        if (property) borders[edge] = docxTableBorder(attribute(property, "val"), attribute(property, "sz"), attribute(property, "color"));
      }
    };
    resolveBorders(properties);
    let fill: string | undefined, resolvedFill = false;
    let direction: XmlElement | undefined;
    let style = definitions.get(attribute(child(child(table, "tblPr"), "tblStyle"), "val") ?? "") ?? fallback;
    for (let visited = 0; style; visited++) {
      if (visited >= definitions.size) throw new Error("Invalid DOCX style inheritance cycle");
      direction ??= child(child(style, "tcPr"), "textDirection");
      const shading = child(child(style, "tcPr"), "shd");
      if (!resolvedFill && shading) { fill = docxShading(attribute(shading, "val"), attribute(shading, "fill"), attribute(shading, "color"),
        ["themeFill", "themeFillTint", "themeFillShade", "themeColor", "themeTint", "themeShade"].some(name => attribute(shading, name) !== undefined), "cell"); resolvedFill = true; }
      indentation ??= child(child(style, "tblPr"), "tblInd");
      alignment ??= attribute(child(child(style, "tblPr"), "jc"), "val");
      const inherited = child(style, "tblPr");
      resolveBorders(inherited);
      margin ??= child(child(inherited, "tblCellMar"), "start") ?? child(child(inherited, "tblCellMar"), "left");
      right ??= child(child(inherited, "tblCellMar"), "end") ?? child(child(inherited, "tblCellMar"), "right");
      border ??= child(child(inherited, "tblBorders"), "start") ?? child(child(inherited, "tblBorders"), "left");
      top ??= child(child(inherited, "tblCellMar"), "top");
      bottom ??= child(child(inherited, "tblCellMar"), "bottom");
      style = definitions.get(attribute(child(style, "basedOn"), "val") ?? "");
    }
    const cell = child(child(table, "tr"), "tc");
    const cellBorders = child(child(cell, "tcPr"), "tcBorders");
    border = child(cellBorders, "start") ?? child(cellBorders, "left") ?? border;
    // Writer defaults the table border distance to 0.19 cm when no margin is authored.
    const halfBorder = border ? (docxTableBorder(attribute(border, "val"), attribute(border, "sz"), attribute(border, "color"))?.width ?? 0) / 2 : 0;
    const offset = compatibilityMode > 0 && compatibilityMode <= 14 ? -Math.max(docxCellMargin(attribute(margin, "w"), 190 * 72 / 2540), halfBorder) : halfBorder;
    return {fill, borders, direction: attribute(direction, "val"), left: docxCellMargin(attribute(margin, "w"), 5.4), right: docxCellMargin(attribute(right, "w"), 5.4), top: docxCellMargin(attribute(top, "w"), 0), bottom: docxCellMargin(attribute(bottom, "w"), 0),
      indent: alignment === "center" || alignment === "right" || alignment === "end" ? 0 : docxTableIndent(attribute(indentation, "w"), attribute(indentation, "type")) + offset};
  };
}
