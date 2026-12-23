import {decodeJpegImage, decodePngImage, encodePngImage} from "@poe-code/image-ast";
import type {XmlElement} from "@poe-code/safe-fs/xml";
import type {OfficeElement, OfficeXml} from "./retained-office-xml.js";

function color(value: string | undefined): number {
  if (value?.length !== 6 || [...value.toLowerCase()].some(c => !"0123456789abcdef".includes(c)))
    throw new Error("Invalid DOCX picture duotone color");
  return Number.parseInt(value, 16);
}

export async function docxImageDuotone(xml: OfficeXml, drawing: OfficeElement): Promise<readonly [number, number] | undefined> {
  for await (const blip of xml.elements(drawing.open + 1, drawing.end, ["blip"]))
    for await (const effect of xml.elements(blip.open + 1, blip.end, ["duotone"], true)) {
      const colors: number[] = [];
      for await (const color of xml.elements(effect.open + 1, effect.end, ["srgbClr"], true)) {
        const range = await xml.attribute(color, "val");
        if (!range || range.length !== 6 || colors.length === 2) throw new Error("Invalid DOCX picture duotone colors");
        let text = "";
        for await (const bytes of xml.xml.value(range, true)) text += new TextDecoder().decode(bytes);
        if (text.length !== 6 || [...text.toLowerCase()].some(c => !"0123456789abcdef".includes(c)))
          throw new Error("Invalid DOCX picture duotone colors");
        colors.push(Number.parseInt(text, 16));
      }
      if (colors.length !== 2) throw new Error("Unsupported DOCX picture duotone: expected two RGB colors");
      return [colors[0]!, colors[1]!];
    }
  return undefined;
}

export function duotonePicturePixels(bytes: Uint8Array, endpoints: readonly [number, number]): void {
  for (let pixel = 0; pixel < bytes.length; pixel += 4) {
    // LO BitmapDuoToneFilter truncates the two contributions separately.
    const luminance = (76 * bytes[pixel]! + 151 * bytes[pixel + 1]! + 29 * bytes[pixel + 2]!) >> 8;
    for (let channel = 0; channel < 3; channel++) {
      const shift = 16 - channel * 8;
      bytes[pixel + channel] = Math.floor((endpoints[0] >> shift & 255) * (255 - luminance) / 255)
        + Math.floor((endpoints[1] >> shift & 255) * luminance / 255);
    }
  }
}

/** The synchronous parser carries pictures as encoded bytes. */
export function docxDuotoneImage(bytes: Uint8Array, blip: XmlElement | undefined): Uint8Array {
  const effect = blip?.children.find(child => child.localName === "duotone");
  if (!effect || effect.children.length !== 2 || effect.children.some(child => child.localName !== "srgbClr")) return bytes;
  const colors = effect.children.map(child => color(child.attributes.find(attribute => attribute.localName === "val")?.value.trim()));
  const decoded = bytes[0] === 137 ? decodePngImage(bytes) : decodeJpegImage(bytes);
  duotonePicturePixels(decoded.data, [colors[0]!, colors[1]!]);
  return encodePngImage({...decoded, space: "srgb", channels: decoded.hasAlpha ? 4 : 3});
}
