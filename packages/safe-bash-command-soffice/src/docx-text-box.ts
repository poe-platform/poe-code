import parseCss from "css-tree/parser";
import {cssLength} from "./html-css-length.js";
import type {OfficeElement, OfficeXml} from "./retained-office-xml.js";
import type {SofficeSnapshot} from "./retained-input.js";

export interface RetainedTextBox {
  kind: "frame" | "custom-shape";
  anchor: "char" | "as-char";
  width: number;
  height: number;
  x: number;
  y: number;
  horizontal: string;
  vertical: string;
  padding: [number, number, number, number];
  paragraphs: SofficeSnapshot;
}

/** Text remains in paged storage; this descriptor contains only geometry. */
export async function docxTextBox(xml: OfficeXml, drawing: OfficeElement): Promise<(Omit<RetainedTextBox, "paragraphs"> & {content: OfficeElement}) | undefined> {
  let content: OfficeElement | undefined;
  for await (const box of xml.elements(drawing.open + 1, drawing.end, ["txbxContent"])) {content = box; break;}
  if (!content) return undefined;
  for await (const ignored of xml.elements(content.open + 1, content.end, ["txbxContent"]))
    throw new Error("Unsupported nested DOCX text box");
  const value = async (element: OfficeElement, name: string) => {
    const range = await xml.attribute(element, name);
    if (!range) return undefined;
    if (range.length > 4096) throw new Error("DOCX text-box attribute limit exceeded");
    let result = "";
    for await (const bytes of xml.xml.value(range, true)) result += new TextDecoder().decode(bytes);
    return result;
  };
  const number = (value: string | undefined, divisor = 1) => {
    const result = value === undefined ? NaN : Number(value) / divisor;
    if (!Number.isFinite(result) || Math.abs(result) > 2147483647 / 20) throw new Error("Invalid DOCX text-box geometry");
    return result;
  };
  const vml = await xml.name(drawing.name) === "pict";
  const result: Omit<RetainedTextBox, "paragraphs"> & {content: OfficeElement} = {
    content, kind: vml ? "frame" : "custom-shape", anchor: "as-char", width: 0, height: 0, x: 0, y: 0,
    horizontal: "page", vertical: "page", padding: [7.2, 3.6, 7.2, 3.6]
  };
  if (vml) {
    for await (const shape of xml.elements(drawing.open + 1, drawing.end, ["shape", "rect"])) {
      const css = parseCss(await value(shape, "style") ?? "", {context: "declarationList"});
      if (css.type !== "DeclarationList") throw new Error("Invalid VML text-box style");
      css.children.forEach(declaration => {
        if (declaration.type !== "Declaration" || declaration.value.type !== "Value") return;
        const token = declaration.value.children.first;
        if (!token) return;
        const name = declaration.property;
        if (["width", "height", "margin-left", "margin-top", "left", "top"].includes(name)) {
          const length = cssLength(token);
          if (length === undefined) throw new Error("Unsupported VML text-box length");
          const key = name === "width" || name === "height" ? name : name === "margin-left" || name === "left" ? "x" : "y";
          result[key] = length;
        } else if (name === "position" && token.type === "Identifier" && token.name === "absolute") result.anchor = "char";
        else if (name === "mso-position-horizontal-relative" && token.type === "Identifier") result.horizontal = token.name === "margin" ? "page-content" : token.name;
        else if (name === "mso-position-vertical-relative" && token.type === "Identifier") result.vertical = token.name;
      });
      for await (const box of xml.elements(shape.open + 1, shape.end, ["textbox"])) {
        const inset = await value(box, "inset");
        if (inset !== undefined) {
          const parts = inset.split(",");
          if (parts.length !== 4) throw new Error("Invalid VML text-box inset");
          for (let i = 0; i < 4; i++) {
            const part = parts[i]!.trim();
            if (!part) continue;
            const parsed = parseCss(part, {context: "value"});
            const length = parsed.type === "Value" ? cssLength(parsed.children.first ?? undefined) : undefined;
            if (length === undefined) throw new Error("Unsupported VML text-box inset");
            result.padding[i] = length;
          }
        }
      }
      break;
    }
  } else {
    for await (const node of xml.elements(drawing.open + 1, drawing.end, ["anchor", "inline"])) {
      result.anchor = await xml.name(node.name) === "inline" ? "as-char" : "char";
      for await (const extent of xml.elements(node.open + 1, node.end, ["extent"], true)) {
        result.width = number(await value(extent, "cx"), 12700);
        result.height = number(await value(extent, "cy"), 12700);
        break;
      }
      for await (const position of xml.elements(node.open + 1, node.end, ["positionH", "positionV"])) {
        const horizontal = await xml.name(position.name) === "positionH";
        const relative = await value(position, "relativeFrom") ?? "page";
        result[horizontal ? "horizontal" : "vertical"] = relative === "margin" ? "page-content" : relative === "column" ? "paragraph" : relative === "character" ? "char" : relative;
        for await (const offset of xml.elements(position.open + 1, position.end, ["posOffset"])) {
          if (offset.body.length > 64) throw new Error("Invalid DOCX text-box offset");
          let raw = "";
          for await (const bytes of xml.xml.value(offset.body, false)) raw += new TextDecoder().decode(bytes);
          result[horizontal ? "x" : "y"] = number(raw, 12700);
        }
      }
      break;
    }
    for await (const properties of xml.elements(drawing.open + 1, drawing.end, ["bodyPr"], true)) {
      for (const [i, name] of ["lIns", "tIns", "rIns", "bIns"].entries()) {
        const inset = await value(properties, name);
        if (inset !== undefined) result.padding[i] = number(inset, 12700);
      }
    }
  }
  if (result.width <= 0 || result.height <= 0) throw new Error("Invalid DOCX text-box size");
  return result;
}
