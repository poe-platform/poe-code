import type { OfficeElement, OfficeXml } from "./retained-office-xml.js";
import type { RetainedImage } from "./retained-blocks.js";

/** DrawingML source edges in thousandths of a percent. */
export function docxImageCropEdges(values: readonly (string | undefined)[]): NonNullable<RetainedImage["crop"]> {
  const crop: [number, number, number, number] = [0, 0, 0, 0];
  for (const [index, value] of values.entries()) {
    if (value === undefined) continue;
    const edge = value.trim();
    const digits = edge.startsWith("-") || edge.startsWith("+") ? edge.slice(1) : edge;
    if (value.length > 64 || !digits || [...digits].some(character => character < "0" || character > "9") || Number(edge) < -2147483648 || Number(edge) > 2147483647)
      throw new Error("Unsupported DOCX image crop: expected a signed 32-bit integer edge");
    crop[index] = Number(edge);
  }
  if (crop[0] + crop[2] >= 100000 || crop[1] + crop[3] >= 100000)
    throw new Error("Unsupported DOCX image crop: empty source rectangle");
  return crop;
}

export async function docxImageCrop(xml: OfficeXml, drawing: OfficeElement): Promise<RetainedImage["crop"]> {
  let crop: RetainedImage["crop"];
  const edges = async (element: OfficeElement) => {
    const values: (string | undefined)[] = [];
    for (const name of ["l", "t", "r", "b"]) {
      const range = await xml.attribute(element, name);
      if (!range) { values.push(undefined); continue; }
      if (range.length > 64) throw new Error("Unsupported DOCX image crop: invalid edge");
      let value = "";
      for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
      values.push(value);
    }
    return docxImageCropEdges(values);
  };
  for await (const rectangle of xml.elements(drawing.open + 1, drawing.end, ["srcRect"], true)) {
    if (crop) throw new Error("Unsupported DOCX image crop: multiple source rectangles");
    crop = await edges(rectangle);
  }
  if (!crop?.some(value => value !== 0)) return undefined;
  for await (const placement of xml.elements(drawing.open + 1, drawing.end, ["tile", "fillRect"], true)) {
    if (await xml.name(placement.name) === "tile" || (await edges(placement)).some(value => value !== 0))
      throw new Error("Unsupported DOCX image crop: tiled or offset destination fill");
  }
  return crop;
}

/** Writer swaps crop edges for horizontal-only reflection, but not both flips. */
export function docxImagePdfCrop({crop, flipHorizontal, flipVertical}: Pick<RetainedImage, "crop" | "flipHorizontal" | "flipVertical">): RetainedImage["crop"] {
  return crop && flipHorizontal && !flipVertical ? [crop[2], crop[1], crop[0], crop[3]] : crop;
}
