import { rasterizeSvg } from "safe-bash-svg-engine/rasterizer";
import type { ImageMetadata, SharpInputOptions } from "../ast.js";
import type { SvgPixel } from "./svg-renderer.js";
import { parseSvgNumber } from "./svg-number.js";

/** A streaming probe: simple paths and unpositioned text stay caller-backed. */
export class SvgArtworkProbe {
  private tag = "";
  private inTag = false;
  private tail = "";
  private root = false;
  private artwork = false;

  write(text: string): boolean {
    if (this.artwork) return true;
    for (const character of text) {
      this.tail = (this.tail + character).slice(-"stroke-miterlimit".length);
      if (this.tail.endsWith("url(") || this.tail.endsWith("stroke-linecap") || this.tail.endsWith("stroke-linejoin") || this.tail === "stroke-miterlimit") return this.artwork = true;
      if (this.tail.endsWith("stroke-dasharray") || this.tail.endsWith("stroke-dashoffset")) return this.artwork = true;
      if (this.tail.endsWith("textLength") || this.tail.endsWith("lengthAdjust")) return this.artwork = true;
      if (character === "<") { this.inTag = true; this.tag = ""; continue; }
      if (!this.inTag) continue;
      if (character === ":") return this.artwork = true;
      if (character === ">" || character === "/" || !character.trim()) {
        if (["tspan", "defs", "symbol", "use", "style", "linearGradient", "radialGradient", "pattern", "mask", "clipPath", "filter", "image", "foreignObject", "script"].includes(this.tag)) return this.artwork = true;
        if (this.tag === "svg") { if (this.root) return this.artwork = true; this.root = true; }
        this.inTag = false;
      } else {
        // Retain only enough to identify supported tags, even in very long names.
        if (this.tag.length <= "radialGradient".length) this.tag += character;
      }
    }
    return false;
  }
}

export function* svgArtworkPixels(text: string, metadata: ImageMetadata, options?: Pick<SharpInputOptions, "checkBudget">): Generator<SvgPixel | undefined> {
  options?.checkBudget?.();
  // SVG without a namespace is accepted by the image API as well as ImageMagick.
  const root = /<svg\b[^>]*>/i.exec(text);
  if (root) {
    let tag = root[0];
    if (!/\sxmlns\s*=/.test(tag)) tag = tag.slice(0, 4) + ' xmlns="http://www.w3.org/2000/svg"' + tag.slice(4);
    // Image metadata admits at least one pixel per axis, including subpixel SVGs.
    tag = tag.replace(/\s(width|height)\s*=\s*(["'])(.*?)\2/g, (attribute, name: "width" | "height", quote: string, value: string) =>
      metadata[name] === 1 && parseSvgNumber(value, Infinity) * metadata.density / 72 < 0.5
        ? ` ${name}=${quote}${72 / metadata.density}${quote}` : attribute);
    text = text.slice(0, root.index) + tag + text.slice(root.index + root[0].length);
  }
  const image = rasterizeSvg(text, metadata.density / 72);
  options?.checkBudget?.();
  if (image.width !== metadata.width || image.height !== metadata.height) throw new RangeError("SVG raster dimensions do not match metadata");
  for (let y = 0; y < image.height; y++) {
    yield undefined;
    for (let x = 0; x < image.width; x++) {
      const at = (y * image.width + x) * 4;
      if (at % 4096 === 0) options?.checkBudget?.();
      const alpha = image.data[at + 3]!;
      // resvg exposes premultiplied bytes; the image surface blends straight RGBA.
      const scale = alpha === 0 ? 0 : 255 / alpha;
      yield [x, y, Math.round(image.data[at]! * scale), Math.round(image.data[at + 1]! * scale), Math.round(image.data[at + 2]! * scale), alpha];
    }
  }
}
