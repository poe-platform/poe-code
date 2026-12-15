import { formatPdfNumber } from "@poe-code/pdf-ast";
import type { OfficeElement, OfficeXml } from "./retained-office-xml.js";
import type { RetainedPdf } from "./retained-pdf-storage.js";
import type { SlideRecords } from "./retained-slide.js";

/** Keep stops in the slide's paged storage; only one stop is decoded at a time. */
export async function retainPptxGradient(index: OfficeXml, fill: OfficeElement, stops: SlideRecords) {
  const attribute = async (element: OfficeElement, name: string) => {
    const range = await index.attribute(element, name);
    if (!range) return undefined;
    if (range.length > 16) throw new Error("Invalid PPTX gradient attribute");
    let value = "";
    for await (const bytes of index.xml.value(range, true)) value += new TextDecoder().decode(bytes);
    return value;
  };
  const integer = async (element: OfficeElement, name: string, maximum: number) => {
    const value = await attribute(element, name);
    if (!value || [...value].some(char => char < "0" || char > "9")) throw new Error("Invalid PPTX gradient " + name);
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number > maximum) throw new Error("Invalid PPTX gradient " + name);
    return number;
  };
  if (![undefined, "none"].includes(await attribute(fill, "flip")) ||
      ![undefined, "1", "true"].includes(await attribute(fill, "rotWithShape")))
    throw new Error("Unsupported PPTX gradient transform");
  // Reject path gradients, theme colors and color/alpha transforms explicitly.
  for (let token = fill.open + 1; token < fill.end; token++) {
    const item = await index.token(token);
    if (item.kind === "start-name" && !["gsLst", "gs", "srgbClr", "lin", "tileRect"].includes(await index.name(item.range)))
      throw new Error("Unsupported PPTX gradient variant");
  }
  let angle: number | undefined, scaled = true;
  for await (const linear of index.elements(fill.open + 1, fill.end, ["lin"], true)) {
    if (angle !== undefined) throw new Error("Invalid PPTX gradient direction");
    angle = await integer(linear, "ang", 21599999);
    const value = await attribute(linear, "scaled");
    if (![undefined, "0", "1", "false", "true"].includes(value)) throw new Error("Invalid PPTX gradient scaling");
    scaled = value !== "0" && value !== "false";
  }
  if (angle === undefined) throw new Error("Unsupported PPTX gradient: expected linear fill");
  for await (const tile of index.elements(fill.open + 1, fill.end, ["tileRect"], true)) {
    for (const name of ["l", "t", "r", "b"]) {
      if ((await attribute(tile, name) ?? "0") !== "0") throw new Error("Unsupported PPTX gradient tile rectangle");
    }
  }
  const first = stops.count;
  let previous = -1;
  for await (const list of index.elements(fill.open + 1, fill.end, ["gsLst"], true)) {
    for await (const stop of index.elements(list.open + 1, list.end, ["gs"], true)) {
      const position = await integer(stop, "pos", 100000);
      if (position <= previous) throw new Error("Unsupported PPTX gradient stop order");
      let rgb: number | undefined;
      for await (const color of index.elements(stop.open + 1, stop.end, ["srgbClr"], true)) {
        const value = await attribute(color, "val");
        if (rgb !== undefined || value?.length !== 6 || [...value].some(char => !"0123456789abcdefABCDEF".includes(char)))
          throw new Error("Invalid PPTX gradient color");
        rgb = Number.parseInt(value, 16);
      }
      if (rgb === undefined) throw new Error("Unsupported PPTX gradient color");
      await stops.add([position / 100000, rgb]);
      previous = position;
    }
  }
  const count = stops.count - first;
  if (count < 2) throw new Error("Invalid PPTX gradient stops");
  return {first, count, angle: angle / 60000, scaled};
}

export async function paintPptxGradient(pdf: RetainedPdf, stops: SlideRecords, first: number, count: number,
  angle: number, scaled: boolean, x: number, top: number, width: number, height: number, flipH: boolean, flipV: boolean) {
  const radians = angle * Math.PI / 180;
  // DrawingML scales the direction before normalization, in physical page units.
  // Stretching unit-square shading instead would invert the aspect-ratio effect.
  const vx = Math.cos(radians) * (scaled ? width : 1), vy = -Math.sin(radians) * (scaled ? height : 1);
  const magnitude = Math.hypot(vx, vy), dx = vx / magnitude, dy = vy / magnitude;
  const length = Math.abs(width * dx) + Math.abs(height * dy);
  const start = (await stops.get(first))[0]!, end = (await stops.get(first + count - 1))[0]!;
  const coords = [width / 2 + dx * length * (start - 0.5), height / 2 + dy * length * (start - 0.5),
    width / 2 + dx * length * (end - 0.5), height / 2 + dy * length * (end - 0.5)];
  const rgb = (color: number) => [16, 8, 0].map(shift => formatPdfNumber((color >> shift & 255) / 255)).join(" ");
  async function* dictionary() {
    yield `<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [${coords.map(formatPdfNumber).join(" ")}] /Domain [${start} ${end}] /Extend [true true] /Function << /FunctionType 3 /Domain [${start} ${end}] /Functions [`;
    let previous = (await stops.get(first))[1]!;
    for (let i = 1; i < count; i++) {
      const color = (await stops.get(first + i))[1]!;
      yield `<< /FunctionType 2 /Domain [0 1] /C0 [${rgb(previous)}] /C1 [${rgb(color)}] /N 1 >> `;
      previous = color;
    }
    yield "] /Bounds [";
    for (let i = 1; i < count - 1; i++) yield `${(await stops.get(first + i))[0]} `;
    yield "] /Encode [";
    for (let i = 1; i < count; i++) yield "0 1 ";
    yield "] >> >>";
  }
  await pdf.append(`${[flipH ? -1 : 1, 0, 0, flipV ? -1 : 1, x + (flipH ? width : 0), top - (flipV ? 0 : height)].map(formatPdfNumber).join(" ")} cm\n`);
  await pdf.shading(dictionary());
}
