import type {RetainedTextFrame} from "./retained-blocks.js";
import type {OfficeElement, OfficeXml} from "./retained-office-xml.js";
import {retainedDocxImageAnchor} from "./docx-image-anchor.js";

/** A text-only WPS drawing owns nested Word paragraphs, not an image payload. */
export async function docxWpsTextFrame(xml: OfficeXml, drawing: OfficeElement): Promise<{content: OfficeElement; frame: RetainedTextFrame} | undefined> {
  for await (const graphic of xml.elements(drawing.open + 1, drawing.end, ["graphicData"])) {
    const attribute = async (element: OfficeElement, name: string) => {
      const range = await xml.attribute(element, name);
      if (!range) return undefined;
      if (range.length > 128) throw new Error("Invalid DOCX text frame: oversized attribute");
      let value = "";
      for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
      return value;
    };
    if (await attribute(graphic, "uri") !== "http://schemas.microsoft.com/office/word/2010/wordprocessingShape") continue;
    for await (const shape of xml.elements(graphic.open + 1, graphic.end, ["wsp"])) {
      for await (const box of xml.elements(shape.open + 1, shape.end, ["txbx"])) {
        for await (const content of xml.elements(box.open + 1, box.end, ["txbxContent"], true)) {
          const position = await retainedDocxImageAnchor(xml, drawing);
          const frame: RetainedTextFrame = {x: position?.x ?? 0, y: position?.y ?? 0, width: 0, height: 0, first: true, rotation: 0,
            word: {id: drawing.first, anchor: position ? "floating" : "inline", horizontalRelativeFrom: position?.horizontalRelativeFrom === "margin" ? "margin" : "page",
              verticalRelativeFrom: position?.verticalRelativeFrom ?? "page", insets: {left: 7.2, right: 7.2, top: 3.6, bottom: 3.6}}};
          const number = async (element: OfficeElement, name: string, fallback?: number) => {
            const raw = await attribute(element, name), value = raw === undefined ? fallback : Number(raw);
            if (value === undefined || !Number.isFinite(value) || raw?.trim() === "") throw new Error("Invalid DOCX text frame dimension");
            return value;
          };
          for await (const extent of xml.elements(drawing.open + 1, graphic.first, ["extent"], true)) {
            frame.width = await number(extent, "cx") / 12700;
            frame.height = await number(extent, "cy") / 12700;
          }
          if (frame.width <= 0 || frame.height <= 0) throw new Error("Invalid DOCX text frame extent");
          for await (const transform of xml.elements(shape.open + 1, box.first, ["xfrm"], true))
            frame.rotation = await number(transform, "rot", 0) / 60000;
          for await (const properties of xml.elements(shape.open + 1, shape.end, ["bodyPr"], true)) {
            for (const [side, name] of [["left", "lIns"], ["right", "rIns"], ["top", "tIns"], ["bottom", "bIns"]] as const)
              frame.word!.insets[side] = await number(properties, name, frame.word!.insets[side] * 12700) / 12700;
            const alignment = await attribute(properties, "anchor");
            frame.verticalAlign = alignment === "ctr" ? "middle" : alignment === "b" ? "bottom" : undefined;
          }
          return {content, frame};
        }
      }
    }
  }
  return undefined;
}
