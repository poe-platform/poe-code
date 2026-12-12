import { readPngMetadata, readJpegMetadata, readSvgMetadata, isSvgBytes, svgRasterSteps, blendSvgPixel } from "@poe-code/image-ast";
import { encodePng } from "@poe-code/pdf-ast";
import { ident, parse as parseCss } from "css-tree";
import { cssLength } from "./html-css-length.js";
import type { DocBlock } from "./html.js";

/** Embedded images need no filesystem or network authority. HTML pixels are 3/4 pt. */
export function htmlDataImage(attributes: readonly {name: string; value: string}[]): DocBlock | undefined {
  const source = attributes.find(attribute => attribute.name === "src")?.value.trim() ?? "";
  const comma = source.indexOf(",");
  const media = source.slice(0, comma).toLowerCase();
  const svg = media === "data:image/svg+xml;base64" || media === "data:image/svg+xml";
  if (comma < 0 || (!svg && media !== "data:image/png;base64" && media !== "data:image/jpeg;base64")) return undefined;
  let imageBytes: Uint8Array;
  try {
    const data = decodeURIComponent(source.slice(comma + 1));
    imageBytes = media.endsWith(";base64") ? Uint8Array.from(atob(data), character => character.charCodeAt(0)) : new TextEncoder().encode(data);
  }
  catch { throw new Error("Invalid embedded HTML image data"); }
  if (media === "data:image/jpeg;base64" && (imageBytes.at(-2) !== 255 || imageBytes.at(-1) !== 217)) throw new Error("Truncated embedded HTML JPEG");
  const intrinsic = svg ? readSvgMetadata(imageBytes) : media === "data:image/png;base64" ? readPngMetadata(imageBytes) : readJpegMetadata(imageBytes);
  const dimension = (name: string) => {
    const value = Number(attributes.find(attribute => attribute.name === name)?.value);
    return Number.isFinite(value) && value > 0 ? value * 0.75 : undefined;
  };
  const width = dimension("width"), height = dimension("height");
  // Resolve HTML sizing first; CSS replaces each axis independently.
  const dimensions = {
    width: width ?? (height === undefined ? intrinsic.width * 0.75 : height * intrinsic.width / intrinsic.height),
    height: height ?? (width === undefined ? intrinsic.height * 0.75 : width * intrinsic.height / intrinsic.width)
  };
  const declarations = parseCss(attributes.find(attribute => attribute.name === "style")?.value ?? "", {context: "declarationList"});
  const important = new Set<string>();
  if (declarations.type === "DeclarationList") declarations.children.forEach(declaration => {
    if (declaration.type !== "Declaration" || declaration.value.type !== "Value") return;
    const property = ident.decode(declaration.property).toLowerCase();
    if (property !== "width" && property !== "height" || important.has(property) && !declaration.important) return;
    const values = declaration.value.children.toArray();
    if (values.length !== 1) return;
    const length = cssLength(values[0]);
    if (length === undefined || length <= 0) return;
    dimensions[property] = length;
    if (declaration.important) important.add(property);
  });
  return {kind: "image", imageBytes, ...dimensions};
}

/** Rasterize through the shared inert SVG renderer, yielding for cancellation.
 * Bound the surface before allocation; resource URLs never receive an IO hook. */
export function* renderHtmlSvg(bytes: Uint8Array): Generator<undefined, Uint8Array> {
  if (!isSvgBytes(bytes)) return bytes;
  const metadata = readSvgMetadata(bytes), {width, height} = metadata;
  const pixels = width * height;
  if (!Number.isSafeInteger(pixels) || pixels > 16 * 1024 * 1024) throw new Error("Embedded SVG pixel limit exceeded");
  const data = new Uint8Array(pixels * 4);
  let work = 0;
  for (const pixel of svgRasterSteps(bytes, undefined, metadata)) {
    if (!pixel || ++work % 4096 === 0) yield undefined;
    if (pixel) {
      const [x, y, r, g, b, a] = pixel;
      blendSvgPixel(data, (y * width + x) * 4, r, g, b, a);
    }
  }
  return encodePng({width, height, data});
}
