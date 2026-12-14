import type { XmlElement } from "@poe-code/safe-fs/xml";
import type { OfficeElement, OfficeXml } from "./retained-office-xml.js";
import type { RetainedImage } from "./retained-blocks.js";

/** Supported floating pictures use explicit offsets and do not wrap text. */
class PageAnchor {
  private x: number | undefined;
  private y: number | undefined;
  private wrap = false;
  private horizontalRelativeFrom: "page" | "margin" = "page";
  private verticalRelativeFrom: "page" | "paragraph" = "page";
  private readonly behindText: boolean;
  constructor(simplePos: string | undefined, behindDoc: string | undefined) {
    if (!["0", "false"].includes(simplePos?.trim() ?? "") || !["0", "false", "1", "true"].includes(behindDoc?.trim() ?? ""))
      throw new Error("Unsupported DOCX floating picture: expected page offsets and boolean behindDoc");
    this.behindText = ["1", "true"].includes(behindDoc!.trim());
  }
  element(name: string, relativeFrom?: string, offset?: string): void {
    if (name === "positionH" || name === "positionV") {
      const value = offset?.trim() ?? "", digits = value.startsWith("-") || value.startsWith("+") ? value.slice(1) : value;
      if (name === "positionH") {
        if (relativeFrom !== "page" && relativeFrom !== "margin") throw new Error("Unsupported DOCX floating picture: horizontal relation");
        this.horizontalRelativeFrom = relativeFrom;
      } else {
        if (relativeFrom !== "page" && relativeFrom !== "paragraph") throw new Error("Unsupported DOCX floating picture: vertical relation");
        this.verticalRelativeFrom = relativeFrom;
      }
      if ((offset?.length ?? 0) > 64 || !digits || [...digits].some(c => c < "0" || c > "9") ||
          !Number.isInteger(Number(value)) || Number(value) < -2147483648 || Number(value) > 2147483647)
        throw new Error("Unsupported DOCX floating picture: expected integer page offsets");
      const axis = name === "positionH" ? "x" : "y";
      if (this[axis] !== undefined) throw new Error("Unsupported DOCX floating picture: duplicate position");
      this[axis] = Number(value) / 12700;
    } else if (name === "wrapNone" && !this.wrap) this.wrap = true;
    else if (!["simplePos", "extent", "effectExtent", "docPr", "cNvGraphicFramePr", "graphic"].includes(name))
      throw new Error(`Unsupported DOCX floating picture: ${name}`);
  }
  position(): NonNullable<RetainedImage["pagePosition"]> {
    if (this.x === undefined || this.y === undefined || !this.wrap)
      throw new Error("Unsupported DOCX floating picture: expected both page offsets and wrapNone");
    return {x: this.x, y: this.y, horizontalRelativeFrom: this.horizontalRelativeFrom, verticalRelativeFrom: this.verticalRelativeFrom, behindText: this.behindText};
  }
}

export function docxImageAnchor(anchors: XmlElement[]): RetainedImage["pagePosition"] {
  if (!anchors.length) return undefined;
  if (anchors.length !== 1) throw new Error("Unsupported DOCX floating picture: multiple anchors");
  const anchor = anchors[0]!;
  const attribute = (element: XmlElement, name: string) => element.attributes.find(a => a.localName === name)?.value;
  const position = new PageAnchor(attribute(anchor, "simplePos"), attribute(anchor, "behindDoc"));
  for (const child of anchor.children) {
    const offset = child.children.length === 1 && child.children[0]!.localName === "posOffset" && child.children[0]!.children.length === 0 ? child.children[0]!.text : undefined;
    position.element(child.localName, attribute(child, "relativeFrom"), offset);
  }
  return position.position();
}

export async function retainedDocxImageAnchor(xml: OfficeXml, drawing: OfficeElement): Promise<RetainedImage["pagePosition"]> {
  let result: RetainedImage["pagePosition"];
  const attribute = async (element: OfficeElement, name: string) => {
    let count = 0;
    for (let index = element.first + 1; index < element.open; index++) {
      const token = await xml.token(index);
      if (token.kind === "attribute-name" && await xml.name(token.range) === name && ++count > 1)
        throw new Error("Unsupported DOCX floating picture: duplicate attribute");
    }
    const range = await xml.attribute(element, name);
    if (!range) return undefined;
    if (range.length > 64) throw new Error("Unsupported DOCX floating picture: oversized attribute");
    let value = "";
    for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
    return value;
  };
  for await (const anchor of xml.elements(drawing.open + 1, drawing.end, ["anchor"], true)) {
    if (result) throw new Error("Unsupported DOCX floating picture: multiple anchors");
    const position = new PageAnchor(await attribute(anchor, "simplePos"), await attribute(anchor, "behindDoc"));
    for (let index = anchor.open + 1; index < anchor.end; index++) {
      const token = await xml.token(index);
      if (token.kind !== "start-name") continue;
      const name = await xml.name(token.range);
      for await (const child of xml.elements(index, anchor.end, [name], true)) {
        let offset: string | undefined, count = 0;
        if (name === "positionH" || name === "positionV") {
          for (let at = child.open + 1; at < child.end; at++) {
            const token = await xml.token(at);
            if (token.kind === "start-name") {
              if (++count > 1 || await xml.name(token.range) !== "posOffset")
                throw new Error("Unsupported DOCX floating picture: expected one position offset");
            }
          }
          for await (const value of xml.elements(child.open + 1, child.end, ["posOffset"], true)) {
            if (value.body.length > 64) throw new Error("Unsupported DOCX floating picture: oversized offset");
            offset = "";
            for await (const bytes of xml.xml.value(value.body, false)) offset += new TextDecoder().decode(bytes);
          }
        }
        position.element(name, await attribute(child, "relativeFrom"), offset);
        index = child.end; break;
      }
    }
    result = position.position();
  }
  return result;
}
