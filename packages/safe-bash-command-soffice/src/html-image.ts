import { readPngMetadata, readJpegMetadata } from "@poe-code/image-ast";
import type { DocBlock } from "./html.js";

/** Embedded PNGs and JPEGs need no filesystem or network authority. HTML pixels are 3/4 pt. */
export function htmlDataImage(attributes: readonly {name: string; value: string}[]): DocBlock | undefined {
  const source = attributes.find(attribute => attribute.name === "src")?.value.trim() ?? "";
  const comma = source.indexOf(",");
  const media = source.slice(0, comma).toLowerCase();
  if (comma < 0 || (media !== "data:image/png;base64" && media !== "data:image/jpeg;base64")) return undefined;
  let imageBytes: Uint8Array;
  try { imageBytes = Uint8Array.from(atob(decodeURIComponent(source.slice(comma + 1))), character => character.charCodeAt(0)); }
  catch { throw new Error("Invalid embedded HTML image data"); }
  if (media === "data:image/jpeg;base64" && (imageBytes.at(-2) !== 255 || imageBytes.at(-1) !== 217)) throw new Error("Truncated embedded HTML JPEG");
  const intrinsic = media === "data:image/png;base64" ? readPngMetadata(imageBytes) : readJpegMetadata(imageBytes);
  const dimension = (name: string) => {
    const value = Number(attributes.find(attribute => attribute.name === name)?.value);
    return Number.isFinite(value) && value > 0 ? value : undefined;
  };
  const width = dimension("width"), height = dimension("height");
  return {kind: "image", imageBytes,
    width: (width ?? (height === undefined ? intrinsic.width : height * intrinsic.width / intrinsic.height)) * 0.75,
    height: (height ?? (width === undefined ? intrinsic.height : width * intrinsic.height / intrinsic.width)) * 0.75};
}
