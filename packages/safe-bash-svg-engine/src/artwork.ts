import { svgLength, type svgLayout } from "./layout.js";
import type { XmlElement } from "@poe-code/xml-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { inheritedStyle } from "./style.js";
import { normalizeColor } from "./color.js";
import { readImageMetadataFromSource } from "@poe-code/image-ast";

/** Select the full renderer before drawing anything; never retry malformed input. */
export async function needsArtwork(root: XmlElement, signal: AbortSignal, maxPixels: number, style: (node: XmlElement, inherited: Record<string, string>) => Record<string, string>, keepImageData = false, onAllocation?: (bytes: number) => void): Promise<boolean> {
  let artwork = false;
  let imagePixels = 0;
  const nodes = [{ node: root, inherited: {} as Record<string, string> }];
  while (nodes.length) {
    await yieldTurn(signal);
    const { node, inherited } = nodes.pop()!;
    const computed = style(node, inherited);
    // Standard PDF fonts cannot encode Unicode or shape combining characters.
    if (["text", "tspan", "a"].includes(node.localName)) {
      for (const content of node.content) if (content.kind === "text" || content.kind === "cdata") {
        for (const character of content.text) if (character.codePointAt(0)! > 255) { artwork = true; break; }
      }
    }
    if (["script", "foreignObject"].includes(node.localName)) throw new SyntaxError(`Unsupported SVG element ${node.localName}`);
    if (node.localName === "image" && (!keepImageData || !computed.href?.startsWith("data:")) || ["use", "linearGradient", "radialGradient", "pattern", "mask", "clipPath", "filter", "marker", "textPath"].includes(node.localName)
      || node !== root && node.localName === "svg") artwork = true;
    if (node.localName === "style" && ["opacity", "clip-path", "mask", "filter", "marker", "url("].some(property => node.text.includes(property))) artwork = true;
    for (const [name, value] of Object.entries(computed)) {
      if (name === "href" && node.localName !== "a" && !value.startsWith("#")) {
        if (!["image", "feImage"].includes(node.localName) || !["data:image/png;base64,", "data:image/jpeg;base64,"].some(prefix => value.startsWith(prefix))) {
          throw new SyntaxError("External SVG resources are not supported");
        }
        const bytes = Uint8Array.from(atob(value.slice(value.indexOf(",") + 1)), character => character.charCodeAt(0));
        const metadata = await readImageMetadataFromSource({ size: bytes.length, async read(position, length) {
          await yieldTurn(signal);
          return bytes.subarray(position, position + length);
        } }, signal);
        imagePixels += metadata.width * metadata.height;
        if (!Number.isFinite(imagePixels) || imagePixels > maxPixels) throw new RangeError("SVG embedded image pixel limit exceeded");
        onAllocation?.(metadata.width * metadata.height * 64 + 512 * 1024);
      }
      if (["clip-path", "mask", "filter", "marker-start", "marker-mid", "marker-end", "opacity", "fill-opacity", "stroke-opacity"].includes(name)
        || name === "d" && (value.includes("a") || value.includes("A"))
        || name === "preserveAspectRatio" && !["xMidYMid", "xMidYMid meet"].includes(value)
        || name === "transform" && value.includes("skew")
        || (["text", "tspan"].includes(node.localName) && ["x", "y", "dx", "dy", "textLength", "letter-spacing", "word-spacing", "baseline-shift", "stroke-width"].includes(name)
          || ["stroke-dasharray", "stroke-dashoffset"].includes(name)) && ["%", "em", "ex"].some(unit => value.includes(unit))
        || ["fill", "stroke"].includes(name) && value.includes("url(")
        || name === "style" && ["opacity", "clip-path", "mask", "filter", "marker", "url("].some(property => value.includes(property))) artwork = true;
    }
    nodes.push(...node.children.map(child => ({ node: child, inherited: inheritedStyle(computed) })));
  }
  return artwork;
}

function escape(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function serialize(node: XmlElement, width?: number, height?: number, dpiX = 96, dpiY = 96, bounds?: { x: number; y: number; width: number; height: number }): string {
  const attributes = node.attributes.filter(attribute => width === undefined || !["width", "height", "xmlns", "overflow", ...(bounds ? ["viewBox"] : [])].includes(attribute.name))
    .map(attribute => {
      let value = attribute.value;
      if (["fill", "stroke"].includes(attribute.localName) && value.trim().toLowerCase() === "none") value = "none";
      if (["fill", "stroke", "color", "stop-color", "flood-color", "lighting-color"].includes(attribute.localName)) value = normalizeColor(value);
      const horizontal = ["x", "x1", "x2", "cx", "rx", "width"].includes(attribute.localName);
      const vertical = ["y", "y1", "y2", "cy", "ry", "height"].includes(attribute.localName);
      if ((horizontal || vertical || ["r", "font-size", "stroke-width"].includes(attribute.localName)) && ["in", "cm", "mm", "pt", "pc"].includes(value.slice(-2))) value = String(svgLength(value, 0, vertical ? dpiY : dpiX));
      return ` ${attribute.name}="${escape(value)}"`;
    }).join("");
  // Only the document root is wrapped for page layout. Its viewport must not
  // clip paint or multiply edge coverage; descendant viewports keep their overflow.
  const viewport = width === undefined ? (node.localName === "svg" && !node.attributes.some(attribute => attribute.name === "xmlns") ? ' xmlns="http://www.w3.org/2000/svg"' : "") : ` xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" overflow="visible"${bounds ? ` viewBox="${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}"` : ""}`;
  const content = node.content.map(child => child.kind === "element" ? serialize(child, undefined, undefined, dpiX, dpiY) : child.kind === "text" || child.kind === "cdata" ? escape(child.text) : "").join("");
  return `<${node.name}${attributes}${viewport}>${content}</${node.name}>`;
}

export async function renderArtwork(root: XmlElement, width: number, height: number, layout: ReturnType<typeof svgLayout>, maxPixels: number, signal: AbortSignal, bounds?: { x: number; y: number; width: number; height: number }, onAllocation?: (bytes: number) => void): Promise<Uint8Array> {
  await yieldTurn(signal);
  const [{ loadWasm }, { createRenderer }, { fonts }] = await Promise.all([import("#svg-wasm"), import("../dist/renderer.js"), import("../dist/font.js")]);
  const renderer = await createRenderer(await loadWasm(), onAllocation);
  await yieldTurn(signal);
  // The WASM build meters every function and loop and caps memory at 256 MiB.
  // Each invocation owns its instance, so a trap cannot poison the next document.
  renderer.budget(100_000_000);
  try {
    const background = layout.backgroundColor && layout.backgroundColor !== "none" ? `<rect width="100%" height="100%" fill="${escape(normalizeColor(layout.backgroundColor))}"/>` : "";
    const source = `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(layout.pageWidth)}" height="${Math.ceil(layout.pageHeight)}">${background}<g transform="translate(${layout.left} ${layout.top}) scale(${layout.scaleX} ${layout.scaleY})">${serialize(root, width, height, layout.dpiX, layout.dpiY, bounds)}</g></svg>`;
    const svg = new renderer.Resvg(source, {
      dpi: 96,
      font: { fontBuffers: fonts, defaultFontSize: 16, defaultFontFamily: "Liberation Sans", sansSerifFamily: "Liberation Sans" }
    });
    await yieldTurn(signal);
    if (Math.ceil(svg.width) * Math.ceil(svg.height) > maxPixels) throw new RangeError("SVG pixel limit exceeded");
    if (svg.imagesToResolve().length) throw new SyntaxError("External SVG resources are not supported");
    const image = svg.render();
    await yieldTurn(signal);
    if (image.width * image.height > maxPixels) throw new RangeError("SVG pixel limit exceeded");
    const png = image.asPng();
    signal.throwIfAborted();
    return png;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof WebAssembly.RuntimeError) throw new RangeError("SVG rendering resource limit exceeded");
    throw error;
  }
}

/** Measure painted geometry without allocating a bitmap or using a fixed viewport. */
export async function measureArtwork(root: XmlElement, dpiX: number, dpiY: number, signal: AbortSignal, onAllocation?: (bytes: number) => void) {
  await yieldTurn(signal);
  const [{ loadWasm }, { createRenderer }, { fonts }] = await Promise.all([import("#svg-wasm"), import("../dist/renderer.js"), import("../dist/font.js")]);
  const renderer = await createRenderer(await loadWasm(), onAllocation);
  renderer.budget(100_000_000);
  try {
    const svg = new renderer.Resvg(serialize(root, undefined, undefined, dpiX, dpiY), {
      dpi: 96, font: { fontBuffers: fonts, defaultFontSize: 16, defaultFontFamily: "Liberation Sans", sansSerifFamily: "Liberation Sans" }
    });
    await yieldTurn(signal);
    const bounds = svg.getBBox();
    if (!bounds || !(bounds.width > 0 && bounds.height > 0)) throw new RangeError("SVG has no dimensions");
    const result = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
    bounds.free(); svg.free();
    return result;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof WebAssembly.RuntimeError) throw new RangeError("SVG rendering resource limit exceeded");
    throw error;
  }
}
