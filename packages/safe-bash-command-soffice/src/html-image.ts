import { readPngMetadata } from "@poe-code/image-ast";
import type { DocBlock } from "./html.js";

/** Embedded PNGs need no filesystem or network authority. HTML pixels are 3/4 pt. */
export function htmlPngImage(attributes: readonly {name: string; value: string}[]): DocBlock | undefined {
  const source = attributes.find(attribute => attribute.name === "src")?.value.trim() ?? "";
  const comma = source.indexOf(",");
  if (comma < 0 || source.slice(0, comma).toLowerCase() !== "data:image/png;base64") return undefined;
  let imageBytes: Uint8Array;
  try { imageBytes = Uint8Array.from(atob(decodeURIComponent(source.slice(comma + 1))), character => character.charCodeAt(0)); }
  catch { throw new Error("Invalid embedded HTML PNG data"); }
  const intrinsic = readPngMetadata(imageBytes);
  const dimension = (name: string) => {
    const value = Number(attributes.find(attribute => attribute.name === name)?.value);
    return Number.isFinite(value) && value > 0 ? value : undefined;
  };
  const width = dimension("width"), height = dimension("height");
  return {kind: "image", imageBytes,
    width: (width ?? (height === undefined ? intrinsic.width : height * intrinsic.width / intrinsic.height)) * 0.75,
    height: (height ?? (width === undefined ? intrinsic.height : width * intrinsic.height / intrinsic.width)) * 0.75};
}
