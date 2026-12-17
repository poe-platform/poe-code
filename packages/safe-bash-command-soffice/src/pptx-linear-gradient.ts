import { formatPdfNumber } from "@poe-code/pdf-ast";
import type { pptxTextStyles } from "./pptx-text-styles.js";
import type { OfficeElement, OfficeXml } from "./retained-office-xml.js";
import type { RetainedPdf } from "./retained-pdf-storage.js";
import type { SlideRecords } from "./retained-slide.js";

/** Keep stops in the slide's paged storage; only one stop is decoded at a time. */
export async function retainPptxGradient(index: OfficeXml, fill: OfficeElement, stops: SlideRecords, styles: Awaited<ReturnType<typeof pptxTextStyles>>) {
  const attribute = async (element: OfficeElement, name: string) => {
    const range = await index.attribute(element, name);
    if (!range) return undefined;
    if (range.length > 16) throw new Error("Invalid PPTX gradient attribute");
    let value = "";
    for await (const bytes of index.xml.value(range, true)) value += new TextDecoder().decode(bytes);
    return value;
  };
  const integer = async (element: OfficeElement, name: string, maximum: number, minimum = 0) => {
    const value = await attribute(element, name);
    if (!value || [...value].some((char, at) => !(char >= "0" && char <= "9" || at === 0 && value.length > 1 && char === "-"))) throw new Error("Invalid PPTX gradient " + name);
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number > maximum || number < minimum) throw new Error("Invalid PPTX gradient " + name);
    return number;
  };
  const flipName = await attribute(fill, "flip") ?? "none", flip = ["none", "x", "y", "xy"].indexOf(flipName);
  const rotation = await attribute(fill, "rotWithShape");
  if (flip < 0 || ![undefined, "0", "1", "false", "true"].includes(rotation))
    throw new Error("Invalid PPTX gradient transform");
  const rotate = rotation !== "0" && rotation !== "false";
  for (let token = fill.open + 1; token < fill.end; token++) {
    const item = await index.token(token);
    if (item.kind === "start-name" && !["gsLst", "gs", "srgbClr", "schemeClr", "sysClr", "lin", "tileRect", "path", "fillToRect",
      "tint", "shade", "lumMod", "lumOff", "hueOff", "hueMod", "satMod", "satOff", "alpha", "alphaMod", "alphaOff"].includes(await index.name(item.range)))
      throw new Error("Unsupported PPTX gradient variant");
  }
  const rectangle = async (element: OfficeElement) => {
    const result: number[] = [];
    for (const name of ["l", "t", "r", "b"])
      result.push(await attribute(element, name) === undefined ? 0 : await integer(element, name, 2147483647, -2147483648) / 100000);
    return result;
  };
  let path = 0, focus = [0, 0, 0, 0];
  for await (const element of index.elements(fill.open + 1, fill.end, ["path"], true)) {
    if (path) throw new Error("Invalid PPTX gradient path");
    path = ["circle", "rect", "shape"].indexOf(await attribute(element, "path") ?? "shape") + 1;
    if (!path) throw new Error("Invalid PPTX gradient path");
    for await (const rect of index.elements(element.open + 1, element.end, ["fillToRect"], true)) focus = await rectangle(rect);
  }
  let angle: number | undefined, scaled = true;
  for await (const linear of index.elements(fill.open + 1, fill.end, ["lin"], true)) {
    if (angle !== undefined) throw new Error("Invalid PPTX gradient direction");
    angle = await integer(linear, "ang", 21599999);
    const value = await attribute(linear, "scaled");
    if (![undefined, "0", "1", "false", "true"].includes(value)) throw new Error("Invalid PPTX gradient scaling");
    scaled = value !== "0" && value !== "false";
  }
  if ((angle === undefined) === (path === 0)) throw new Error("Invalid PPTX gradient direction");
  let tile = [0, 0, 0, 0];
  for await (const rect of index.elements(fill.open + 1, fill.end, ["tileRect"], true)) tile = await rectangle(rect);
  if (tile[0]! + tile[2]! >= 1 || tile[1]! + tile[3]! >= 1 || focus[0]! + focus[2]! > 1 || focus[1]! + focus[3]! > 1)
    throw new Error("Invalid PPTX gradient rectangle");
  const first = stops.count;
  let previous = -1, transparent = false;
  for await (const list of index.elements(fill.open + 1, fill.end, ["gsLst"], true)) {
    for await (const stop of index.elements(list.open + 1, list.end, ["gs"], true)) {
      const position = await integer(stop, "pos", 100000);
      if (position < previous) throw new Error("Unsupported PPTX gradient stop order");
      let rgb: number | undefined, alpha = 1;
      for await (const color of index.elements(stop.open + 1, stop.end, ["srgbClr", "schemeClr", "sysClr"], true)) {
        if (rgb !== undefined) throw new Error("Invalid PPTX gradient color");
        if (await index.name(color.name) === "srgbClr") {
          const value = await attribute(color, "val");
          if (value?.length !== 6 || [...value].some(char => !"0123456789abcdefABCDEF".includes(char)))
            throw new Error("Invalid PPTX gradient color");
        }
        rgb = await styles.paintColor(index, color);
        for await (const transform of index.elements(color.open + 1, color.end, ["alpha", "alphaMod", "alphaOff"], true)) {
          const kind = await index.name(transform.name);
          const amount = await integer(transform, "val", kind === "alphaMod" ? 2147483647 : 100000, kind === "alphaOff" ? -100000 : 0) / 100000;
          alpha = Math.max(0, Math.min(1, kind === "alpha" ? amount : kind === "alphaMod" ? alpha * amount : alpha + amount));
        }
      }
      if (rgb === undefined) throw new Error("Invalid PPTX gradient color");
      await stops.add([position / 100000, rgb, alpha]);
      transparent ||= alpha !== 1;
      previous = position;
    }
  }
  const count = stops.count - first;
  if (count < 2) throw new Error("Invalid PPTX gradient stops");
  return {first, count, angle: (angle ?? 0) / 60000, scaled, path, rotate, flip, tile, focus, transparent};
}

export async function paintPptxGradient(pdf: RetainedPdf, stops: SlideRecords, first: number, count: number,
  angle: number, scaled: boolean, x: number, top: number, width: number, height: number, flipH: boolean, flipV: boolean) {
  const radians = angle * Math.PI / 180;
  // DrawingML scales the direction before normalization, in physical page units.
  // Stretching unit-square shading instead would invert the aspect-ratio effect.
  const vx = Math.cos(radians) * (scaled ? width : 1), vy = -Math.sin(radians) * (scaled ? height : 1);
  const magnitude = Math.hypot(vx, vy), dx = vx / magnitude, dy = vy / magnitude;
  const length = Math.abs(width * dx) + Math.abs(height * dy);
  const coords = [width / 2 + dx * length * -0.5, height / 2 + dy * length * -0.5,
    width / 2 + dx * length * 0.5, height / 2 + dy * length * 0.5];
  const rgb = (color: number) => [16, 8, 0].map(shift => formatPdfNumber((color >> shift & 255) / 255)).join(" ");
  async function* dictionary() {
    yield `<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [${coords.map(formatPdfNumber).join(" ")}] /Domain [0 1] /Extend [true true] /Function << /FunctionType 3 /Domain [0 1] /Functions [`;
    let previous = [0, (await stops.get(first))[1]!], segments = 0;
    for (let i = 0; i <= count; i++) {
      const stop = i === count ? [1, previous[1]!] : await stops.get(first + i);
      if (stop[0]! > previous[0]!) {
        yield `<< /FunctionType 2 /Domain [0 1] /C0 [${rgb(previous[1]!)}] /C1 [${rgb(stop[1]!)}] /N 1 >> `;
        segments++;
      }
      previous = stop;
    }
    yield "] /Bounds [";
    let boundary = 0;
    for (let i = 0; i < count; i++) {
      const position = (await stops.get(first + i))[0]!;
      if (position > boundary && position < 1) { yield `${position} `; boundary = position; }
    }
    yield "] /Encode [";
    for (let i = 0; i < segments; i++) yield "0 1 ";
    yield "] >> >>";
  }
  await pdf.append(`${[flipH ? -1 : 1, 0, 0, flipV ? -1 : 1, x + (flipH ? width : 0), top - (flipV ? 0 : height)].map(formatPdfNumber).join(" ")} cm\n`);
  await pdf.shading(dictionary());
}
