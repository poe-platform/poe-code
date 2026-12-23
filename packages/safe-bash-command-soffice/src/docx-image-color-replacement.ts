import {decodeJpegImage, decodePngImage, encodePngImage} from "@poe-code/image-ast";
import type {XmlElement} from "@poe-code/safe-fs/xml";
import type {OfficeElement, OfficeXml} from "./retained-office-xml.js";
import type {RetainedImage} from "./retained-blocks.js";

function color(value: string | undefined): number {
  if (value?.length !== 6 || [...value.toLowerCase()].some(c => !"0123456789abcdef".includes(c)))
    throw new Error("Invalid DOCX picture color replacement");
  return Number.parseInt(value, 16);
}

function destinationAlpha(value: string | undefined): number {
  if (!value || [...value].some(c => !"0123456789".includes(c)) || Number(value) > 100000)
    throw new Error("Invalid DOCX picture color replacement alpha");
  // LibreOffice rounds transparency to whole percent before truncating alpha.
  return Math.trunc((100 - Math.round((100000 - Number(value)) / 1000)) * 2.55);
}

/** Explicit sRGB endpoints with an optional standalone destination alpha. */
export async function docxImageColorReplacement(xml: OfficeXml, drawing: OfficeElement): Promise<RetainedImage["colorReplacement"]> {
  for await (const blip of xml.elements(drawing.open + 1, drawing.end, ["blip"]))
    for await (const change of xml.elements(blip.open + 1, blip.end, ["clrChange"])) {
      let from: number | undefined, to: number | undefined, alpha: number | undefined;
      for await (const endpoint of xml.elements(change.open + 1, change.end, ["clrFrom", "clrTo"]))
        for await (const rgb of xml.elements(endpoint.open + 1, endpoint.end, ["srgbClr"], true)) {
          for (let token = rgb.open + 1; token < rgb.end; token++) {
            const entry = await xml.token(token);
            if (entry.kind !== "start-name") continue;
            if (await xml.name(endpoint.name) !== "clrTo" || await xml.name(entry.range) !== "alpha" || alpha !== undefined) return undefined;
            for await (const transform of xml.elements(token, rgb.end, ["alpha"], true)) {
              for (let child = transform.open + 1; child < transform.end; child++)
                if ((await xml.token(child)).kind === "start-name") return undefined;
              const range = await xml.attribute(transform, "val");
              if (!range || range.length > 64) throw new Error("Invalid DOCX picture color replacement alpha");
              let value = "";
              for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
              alpha = destinationAlpha(value.trim());
              token = transform.end;
              break;
            }
          }
          const range = await xml.attribute(rgb, "val");
          if (!range || range.length > 64) throw new Error("Invalid DOCX picture color replacement");
          let value = "";
          for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
          if (await xml.name(endpoint.name) === "clrFrom") from = color(value.trim());
          else to = color(value.trim());
        }
      if (from !== undefined && to !== undefined && (from !== to || alpha !== undefined && alpha < 254))
        return alpha === undefined ? [from, to] : [from, to, alpha];
    }
  return undefined;
}

export function replacePictureColors(bytes: Uint8Array, [from, to, alpha]: NonNullable<RetainedImage["colorReplacement"]>, format: "png" | "jpeg", hasAlpha: boolean): void {
  const red = from >> 16 & 255, green = from >> 8 & 255, blue = from & 255;
  // Native JPEG import uses tolerance 15 and keeps pixels opaque. PNG uses
  // tolerance 1, with alpha 254 for exact matches and retained transparent holes.
  const tolerance = format === "jpeg" ? 15 : 1;
  for (let pixel = 0; pixel < bytes.length; pixel += 4) {
    const matches = Math.abs(bytes[pixel]! - red) <= tolerance && Math.abs(bytes[pixel + 1]! - green) <= tolerance && Math.abs(bytes[pixel + 2]! - blue) <= tolerance;
    // The recorded RGBA path compares only blue, independently of RGB tolerance,
    // and replaces existing alpha. Opaque RGB only gains a mask at zero alpha.
    if (alpha !== undefined && (hasAlpha ? bytes[pixel + 2] === blue : alpha === 0 && matches)) bytes[pixel + 3] = alpha;
    if (!matches) continue;
    if (format === "png" && alpha === undefined && bytes[pixel] === red && bytes[pixel + 1] === green && bytes[pixel + 2] === blue)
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
  let alpha: number | undefined;
  for (const name of ["clrFrom", "clrTo"]) {
    const rgb = effect.children.find(child => child.localName === name)?.children.find(child => child.localName === "srgbClr");
    if (!rgb) return bytes;
    for (const transform of rgb.children) {
      if (name !== "clrTo" || transform.localName !== "alpha" || alpha !== undefined || transform.children.length) return bytes;
      alpha = destinationAlpha(transform.attributes.find(attribute => attribute.localName === "val")?.value.trim());
    }
    endpoints.push(color(rgb.attributes.find(attribute => attribute.localName === "val")?.value.trim()));
  }
  if (jpeg && alpha !== undefined || endpoints[0] === endpoints[1] && (alpha === undefined || alpha === 254)) return bytes;
  const decoded = (jpeg ? decodeJpegImage : decodePngImage)(bytes);
  replacePictureColors(decoded.data, alpha === undefined ? [endpoints[0]!, endpoints[1]!] : [endpoints[0]!, endpoints[1]!, alpha], jpeg ? "jpeg" : "png", decoded.hasAlpha);
  const hasAlpha = !jpeg && (decoded.hasAlpha || alpha === undefined || alpha === 0);
  return encodePngImage({...decoded, channels: alpha === undefined || hasAlpha ? 4 : 3, hasAlpha});
}
