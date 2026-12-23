import {decodeJpegToStorage, decodePngToStorage, encodePngFromStorage} from "@poe-code/image-ast";
import type {PagedStorage} from "@poe-code/safe-fs/storage";
import {yieldTurn} from "safe-bash-contracts/yield";
import type {OfficeElement, OfficeXml} from "./retained-office-xml.js";
import type {SofficeSnapshot} from "./retained-input.js";
import {RetainedSpans} from "./retained-spans.js";

/** Bake the standalone explicit PNG/JPEG replacement when importing editable ODT. */
export async function docxImageColorChange(xml: OfficeXml, drawing: OfficeElement, image: SofficeSnapshot, storage: PagedStorage, signal: AbortSignal): Promise<SofficeSnapshot> {
  async function* children(parent: OfficeElement): AsyncGenerator<OfficeElement> {
    for (let index = parent.open + 1; index < parent.end; index++) {
      const token = await xml.token(index);
      if (token.kind !== "start-name") continue;
      for await (const child of xml.elements(index, parent.end, [await xml.name(token.range)], true)) {
        yield child;
        index = child.end;
        break;
      }
    }
  }
  let from: number | undefined, to: number | undefined, alpha: number | undefined, change: OfficeElement | undefined;
  for await (const blip of xml.elements(drawing.open + 1, drawing.end, ["blip"]))
    for await (const effect of children(blip)) {
      // Other blip effects and repeated replacements need their own ordering contract.
      if (change || await xml.name(effect.name) !== "clrChange") return image;
      change = effect;
    }
  if (!change) return image;
  for await (const endpoint of children(change)) {
    const name = await xml.name(endpoint.name);
    if (name !== "clrFrom" && name !== "clrTo") return image;
    if (name === "clrFrom" ? from !== undefined : to !== undefined) return image;
    let value: number | undefined;
    for await (const color of children(endpoint)) {
      if (value !== undefined || await xml.name(color.name) !== "srgbClr") return image;
      // Only a standalone destination alpha is supported alongside explicit RGB.
      for await (const transform of children(color)) {
        if (name !== "clrTo" || alpha !== undefined || await xml.name(transform.name) !== "alpha"
          || !(await children(transform).next()).done) return image;
        const range = await xml.attribute(transform, "val");
        if (!range || range.length > 64) throw new Error("Invalid DOCX picture replacement alpha");
        let value = "";
        for await (const bytes of xml.xml.value(range, true)) value += new TextDecoder().decode(bytes);
        value = value.trim();
        if (!value || [...value].some(c => !"0123456789".includes(c)) || Number(value) > 100000)
          throw new Error("Invalid DOCX picture replacement alpha");
        alpha = Number(value);
      }
      const range = await xml.attribute(color, "val");
      if (!range || range.length > 64) throw new Error("Invalid DOCX picture replacement color");
      let rgb = "";
      for await (const bytes of xml.xml.value(range, true)) rgb += new TextDecoder().decode(bytes);
      rgb = rgb.trim();
      if (rgb.length !== 6 || [...rgb.toLowerCase()].some(c => !"0123456789abcdef".includes(c)))
        throw new Error("Invalid DOCX picture replacement color");
      value = Number.parseInt(rgb, 16);
    }
    if (name === "clrFrom") from = value; else to = value;
  }
  if (from === undefined || to === undefined || (from === to && (alpha === undefined || alpha === 100000))) return image;
  const source = {size: image.size, read: (offset: number, length: number) => storage.read(image.position + offset, length)};
  const signature = await source.read(0, Math.min(8, source.size));
  const jpeg = signature[0] === 255 && signature[1] === 216 && signature[2] === 255;
  if (jpeg ? alpha !== undefined : ![137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => signature[index] === byte)) return image;
  const decoded = await (jpeg ? decodeJpegToStorage : decodePngToStorage)(source, storage, signal, {unlimited: true});
  const tolerance = jpeg ? 15 : 1;
  const red = from >>> 16, green = from >>> 8 & 255, blue = from & 255;
  // LibreOffice rounds transparency to whole percent, then truncates alpha.
  const targetAlpha = Math.trunc((100 - Math.round((100000 - (alpha ?? 100000)) / 1000)) * 2.55);
  let changed = false;
  for (let offset = 0; offset < decoded.width * decoded.height * 4; offset += 16384) {
    signal.throwIfAborted();
    const bytes = await storage.read(decoded.position + offset, Math.min(16384, decoded.width * decoded.height * 4 - offset));
    let dirty = false;
    for (let pixel = 0; pixel < bytes.length; pixel += 4) {
      const matches = Math.abs(bytes[pixel]! - red) <= tolerance && Math.abs(bytes[pixel + 1]! - green) <= tolerance && Math.abs(bytes[pixel + 2]! - blue) <= tolerance;
      // RGBA alpha compares the exact blue index independently of RGB tolerance.
      // Opaque RGB only creates a transparency mask for a zero-alpha destination.
      if ((decoded.hasAlpha ? bytes[pixel + 2] === blue : targetAlpha === 0 && matches) && bytes[pixel + 3] !== targetAlpha) {
        bytes[pixel + 3] = targetAlpha;
        dirty = true;
      }
      if (matches && (bytes[pixel] !== to >>> 16 || bytes[pixel + 1] !== (to >>> 8 & 255) || bytes[pixel + 2] !== (to & 255))) {
        bytes[pixel] = to >>> 16; bytes[pixel + 1] = to >>> 8 & 255; bytes[pixel + 2] = to & 255;
        dirty = true;
      }
    }
    if (dirty) {await storage.write(decoded.position + offset, bytes); changed = true;}
    await yieldTurn(signal);
  }
  if (!changed && !jpeg) return image;
  const encoded = new RetainedSpans(storage, signal);
  const hasAlpha = decoded.hasAlpha || targetAlpha === 0;
  for await (const bytes of encodePngFromStorage({width: decoded.width, height: decoded.height,
    position: decoded.position, format: "png", depth: "uchar", space: "srgb", channels: hasAlpha ? 4 : 3, hasAlpha, density: decoded.density,
    ...(decoded.resolution ? {resolution: decoded.resolution} : {})}, storage, signal)) {
    await encoded.add({position: await storage.append(bytes), size: bytes.length});
  }
  return encoded.finish();
}
