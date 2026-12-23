import {decodeJpegImage, decodePngImage, encodePngImage} from "@poe-code/image-ast";
import type {XmlElement} from "@poe-code/safe-fs/xml";
import type {OfficeElement, OfficeXml} from "./retained-office-xml.js";
import type {RetainedImage} from "./retained-blocks.js";

function color(value: string | undefined): number {
  if (value?.length !== 6 || [...value.toLowerCase()].some(c => !"0123456789abcdef".includes(c)))
    throw new Error("Invalid DOCX picture color replacement");
  return Number.parseInt(value, 16);
}

/** Explicit, unmodified sRGB endpoints; theme and alpha transforms need separate handling. */
export async function docxImageColorReplacement(xml: OfficeXml, drawing: OfficeElement): Promise<RetainedImage["colorReplacement"]> {
  for await (const blip of xml.elements(drawing.open + 1, drawing.end, ["blip"]))
    for await (const change of xml.elements(blip.open + 1, blip.end, ["clrChange"])) {
      let from: number | undefined, to: number | undefined;
      for await (const endpoint of xml.elements(change.open + 1, change.end, ["clrFrom", "clrTo"]))
        for await (const rgb of xml.elements(endpoint.open + 1, endpoint.end, ["srgbClr"], true)) {
          for (let token = rgb.open + 1; token < rgb.end; token++)
            if ((await xml.token(token)).kind === "start-name") return undefined;
          const range = await xml.attribute(rgb, "val");
          if (!range || range.length > 64) throw new Error("Invalid DOCX picture color replacement");
          let value = "";
          for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
          if (await xml.name(endpoint.name) === "clrFrom") from = color(value.trim());
          else to = color(value.trim());
        }
      if (from !== undefined && to !== undefined && from !== to) return [from, to];
    }
  return undefined;
}

export function replacePictureColors(bytes: Uint8Array, [from, to]: readonly [number, number], format: "png" | "jpeg" = "png"): void {
  const red = from >> 16 & 255, green = from >> 8 & 255, blue = from & 255;
  // Native JPEG import uses tolerance 15 and keeps pixels opaque. PNG uses
  // tolerance 1, with alpha 254 for exact matches and retained transparent holes.
  const tolerance = format === "jpeg" ? 15 : 1;
  for (let pixel = 0; pixel < bytes.length; pixel += 4) {
    if (Math.abs(bytes[pixel]! - red) > tolerance || Math.abs(bytes[pixel + 1]! - green) > tolerance || Math.abs(bytes[pixel + 2]! - blue) > tolerance) continue;
    if (format === "png" && bytes[pixel] === red && bytes[pixel + 1] === green && bytes[pixel + 2] === blue)
      bytes[pixel + 3] = Math.min(bytes[pixel + 3]!, 254);
    bytes[pixel] = to >> 16 & 255; bytes[pixel + 1] = to >> 8 & 255; bytes[pixel + 2] = to & 255;
  }
}

/** The synchronous parser carries pictures as encoded bytes. */
export function docxColorReplacementImage(bytes: Uint8Array, blip: XmlElement | undefined): Uint8Array {
  const effect = blip?.children.find(child => child.localName === "clrChange");
  const jpeg = bytes[0] === 255 && bytes[1] === 216;
  if (!effect || !jpeg && bytes[0] !== 137) return bytes;
  const endpoints: number[] = [];
  for (const name of ["clrFrom", "clrTo"]) {
    const rgb = effect.children.find(child => child.localName === name)?.children.find(child => child.localName === "srgbClr");
    if (!rgb || rgb.children.length) return bytes;
    endpoints.push(color(rgb.attributes.find(attribute => attribute.localName === "val")?.value.trim()));
  }
  if (endpoints[0] === endpoints[1]) return bytes;
  const decoded = (jpeg ? decodeJpegImage : decodePngImage)(bytes);
  replacePictureColors(decoded.data, [endpoints[0]!, endpoints[1]!], jpeg ? "jpeg" : "png");
  return encodePngImage({...decoded, channels: 4, hasAlpha: !jpeg});
}
