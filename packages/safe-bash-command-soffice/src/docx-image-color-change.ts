import {decodePngToStorage, encodePngFromStorage} from "@poe-code/image-ast";
import type {PagedStorage} from "@poe-code/safe-fs/storage";
import {yieldTurn} from "safe-bash-contracts/yield";
import type {OfficeElement, OfficeXml} from "./retained-office-xml.js";
import type {SofficeSnapshot} from "./retained-input.js";
import {RetainedSpans} from "./retained-spans.js";

/** Bake the standalone explicit PNG replacement when importing editable ODT. */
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
  let from: number | undefined, to: number | undefined, change: OfficeElement | undefined;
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
      // Theme colors, alpha changes and color transforms are outside this path.
      if (!(await children(color).next()).done) return image;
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
  if (from === undefined || to === undefined || from === to) return image;
  const source = {size: image.size, read: (offset: number, length: number) => storage.read(image.position + offset, length)};
  const signature = await source.read(0, Math.min(8, source.size));
  if (![137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => signature[index] === byte)) return image;
  const decoded = await decodePngToStorage(source, storage, signal, {unlimited: true});
  const red = from >>> 16, green = from >>> 8 & 255, blue = from & 255;
  let changed = false;
  for (let offset = 0; offset < decoded.width * decoded.height * 4; offset += 16384) {
    signal.throwIfAborted();
    const bytes = await storage.read(decoded.position + offset, Math.min(16384, decoded.width * decoded.height * 4 - offset));
    let dirty = false;
    for (let pixel = 0; pixel < bytes.length; pixel += 4) {
      // Recorded PNG alpha update uses the exact blue index independently of
      // the RGB tolerance: exact 204060 gives alpha 254, near1 leaves alpha 255.
      if (decoded.hasAlpha && bytes[pixel + 2] === blue && bytes[pixel + 3] !== 254) {
        bytes[pixel + 3] = 254;
        dirty = true;
      }
      if (Math.abs(bytes[pixel]! - red) <= 1 && Math.abs(bytes[pixel + 1]! - green) <= 1 && Math.abs(bytes[pixel + 2]! - blue) <= 1) {
        bytes[pixel] = to >>> 16; bytes[pixel + 1] = to >>> 8 & 255; bytes[pixel + 2] = to & 255;
        dirty = true;
      }
    }
    if (dirty) {await storage.write(decoded.position + offset, bytes); changed = true;}
    await yieldTurn(signal);
  }
  if (!changed) return image;
  const encoded = new RetainedSpans(storage, signal);
  for await (const bytes of encodePngFromStorage({width: decoded.width, height: decoded.height,
    position: decoded.position, format: "png", depth: "uchar", space: "srgb", channels: 4, hasAlpha: decoded.hasAlpha, density: decoded.density,
    ...(decoded.resolution ? {resolution: decoded.resolution} : {})}, storage, signal)) {
    await encoded.add({position: await storage.append(bytes), size: bytes.length});
  }
  return encoded.finish();
}
