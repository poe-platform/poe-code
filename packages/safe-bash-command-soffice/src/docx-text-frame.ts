import parseCss from "css-tree/parser";
import {generate as generateCss} from "css-tree";
import type {XmlElement} from "@poe-code/safe-fs/xml";
import type {OfficeElement, OfficeXml} from "./retained-office-xml.js";

export interface DocxTextFrame {
  x: number; y: number; width: number; height: number;
  inline: boolean;
  insets: [number, number, number, number];
}

class FrameGeometry {
  frame: DocxTextFrame = {x: 0, y: 0, width: 0, height: 0, inline: false, insets: [7.2, 3.6, 7.2, 3.6]};
  axis = "";
  supported = true;
  element(name: string, attrs: Map<string, string>, text = "") {
    const frame = this.frame;
    if (name === "inline") frame.inline = true;
    if (name === "extent") {frame.width = Number(attrs.get("cx")) / 12700; frame.height = Number(attrs.get("cy")) / 12700;}
    if (name === "positionH" || name === "positionV") {
      if (attrs.get("relativeFrom") !== "page") this.supported = false;
      this.axis = name;
    }
    if (name === "align") this.supported = false;
    if (name === "posOffset") frame[this.axis === "positionH" ? "x" : "y"] = Number(text) / 12700;
    if (name === "bodyPr") frame.insets = ["lIns", "tIns", "rIns", "bIns"].map((key, index) => attrs.has(key) ? Number(attrs.get(key)) / 12700 : frame.insets[index]!) as DocxTextFrame["insets"];
    if (name === "shape" || name === "rect") {
      const css = parseCss(attrs.get("style") ?? "", {context: "declarationList"});
      if (css.type !== "DeclarationList") return;
      const style = new Map<string, string>();
      for (const node of css.children) if (node.type === "Declaration") style.set(node.property, generateCss(node.value));
      // Missing VML anchors are not page coordinates; retain the unsupported-frame fallback.
      if (["mso-position-horizontal-relative", "mso-position-vertical-relative"].some(key => style.get(key) !== "page")) this.supported = false;
      const points = (value: string | undefined) => value?.endsWith("pt") ? Number(value.slice(0, -2)) : Number(value ?? 0);
      frame.x = points(style.get("margin-left")); frame.y = points(style.get("margin-top"));
      frame.width = points(style.get("width")); frame.height = points(style.get("height"));
      // VML shape extents are inclusive twip bounds.
      if (frame.width > 0) frame.width += 0.05;
      if (frame.height > 0) frame.height += 0.05;
    }
    if (name === "textbox" && attrs.has("inset")) frame.insets = attrs.get("inset")!.split(",").map(value => {
      const text = value.trim(); return text.endsWith("pt") ? Number(text.slice(0, -2)) : Number(text);
    }) as DocxTextFrame["insets"];
  }
  result() {
    if (!this.supported || this.frame.width === 0 || this.frame.height === 0) return undefined;
    if (![this.frame.x, this.frame.y, this.frame.width, this.frame.height, ...this.frame.insets].every(Number.isFinite)
      || this.frame.width <= 0 || this.frame.height <= 0 || this.frame.insets.length !== 4) throw new Error("Invalid DOCX text frame geometry");
    return this.frame;
  }
}

export function docxTextFrame(element: XmlElement) {
  const geometry = new FrameGeometry();
  function visit(node: XmlElement) {
    if (node.localName === "txbxContent") return;
    geometry.element(node.localName, new Map(node.attributes.map(attr => [attr.localName, attr.value])), node.text);
    for (const child of node.children) visit(child);
  }
  visit(element);
  return geometry.result();
}

export async function retainedDocxTextFrame(xml: OfficeXml, element: OfficeElement) {
  const geometry = new FrameGeometry();
  async function visit(element: OfficeElement) {
    for await (const node of xml.elements(element.open + 1, element.end, ["inline", "anchor", "extent", "positionH", "positionV", "posOffset", "align", "bodyPr", "shape", "rect", "textbox", "txbxContent"], true)) {
      const name = await xml.name(node.name);
      if (name === "txbxContent") continue;
      const attrs = new Map<string, string>();
      for (const key of ["cx", "cy", "relativeFrom", "lIns", "tIns", "rIns", "bIns", "style", "inset"]) {
        const range = await xml.attribute(node, key);
        if (!range) continue;
        if (range.length > 4096) throw new Error("Invalid DOCX text frame geometry");
        let value = "";
        for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
        attrs.set(key, value);
      }
      let text = "";
      if (name === "posOffset") for await (const bytes of xml.xml.read(node.body)) {if (text.length + bytes.length > 64) throw new Error("Invalid DOCX text frame offset"); text += new TextDecoder().decode(bytes);}
      geometry.element(name, attrs, text);
      await visit(node);
    }
  }
  await visit(element);
  return geometry.result();
}
