import { epsBounds, epsCompositingBounds } from "./eps-bounds.js";
import { checkSvgElements, takeSvgBytes } from "./limits.js";
import { prepareSvg } from "./document-options.js";
import { length } from "./length.js";
import { attributes, inheritedStyle, svgStyles, validateStyle } from "./style.js";
import { layoutSvgText } from "./text.js";
import { measureArtwork, needsArtwork, renderArtwork } from "./artwork.js";
import { parseXmlSteps, type XmlElement } from "@poe-code/xml-ast";
import { parseColor } from "@poe-code/image-ast";
import { lexer } from "css-tree";
import { normalizeColor } from "./color.js";
import { svgFillPath } from "./fill-path.js";
import { PdfDocument, decodeStreamObject, cosArray, cosDict, cosName, cosNumber, cosString, cosStream, dictDelete, dictGet, dictSet, renderDisplayListToPngSteps, renderDisplayListToSvgSteps, renderDisplayListToBitmapSteps, canEncodePostscriptPaintSteps, encodePostscriptPaintSteps, type PdfContentNode, type PdfPathSegment } from "@poe-code/pdf-ast";
import { drainCooperativeSteps, yieldTurn } from "safe-bash-contracts/yield";

import { svgLayout, svgLength, type SvgRenderOptions } from "./layout.js";
export type { SvgRenderOptions } from "./layout.js";

async function tokens(source: string, signal: AbortSignal): Promise<(string | number)[]> {
  const result: (string | number)[] = [];
  let i = 0;
  while (i < source.length) {
    if (result.length % 256 === 0) await yieldTurn(signal);
    const char = source[i]!;
    if (char.trim() === "" || char === ",") { i++; continue; }
    if (!"0123456789.+-".includes(char)) { result.push(char); i++; continue; }
    const start = i;
    if (source[i] === "+" || source[i] === "-") i++;
    while (i < source.length && "0123456789".includes(source[i]!)) i++;
    if (source[i] === ".") {
      i++;
      while (i < source.length && "0123456789".includes(source[i]!)) i++;
    }
    if (source[i] === "e" || source[i] === "E") {
      i++; if (source[i] === "+" || source[i] === "-") i++;
      while (i < source.length && "0123456789".includes(source[i]!)) i++;
    }
    const number = Number(source.slice(start, i));
    if (!Number.isFinite(number)) throw new SyntaxError("Invalid SVG number");
    result.push(number);
  }
  return result;
}

async function numbers(source: string, signal: AbortSignal): Promise<number[]> {
  return (await tokens(source, signal)).map(value => { if (typeof value !== "number") throw new SyntaxError("Expected SVG number"); return value; });
}

async function path(source: string, signal: AbortSignal): Promise<PdfPathSegment[]> {
  const input = await tokens(source, signal);
  if (input.length && input[0] !== "M" && input[0] !== "m") throw new SyntaxError("SVG path must begin with moveto");
  const output: PdfPathSegment[] = [];
  let i = 0; let command = ""; let x = 0; let y = 0; let startX = 0; let startY = 0;
  let controlX = 0; let controlY = 0; let previous = "";
  const number = () => { const value = input[i++]; if (typeof value !== "number") throw new SyntaxError("Invalid SVG path"); return value; };
  while (i < input.length) {
    if (output.length % 256 === 0) await yieldTurn(signal);
    if (typeof input[i] === "string") command = input[i++] as string;
    const upper = command.toUpperCase(); const relative = command !== upper;
    const px = () => number() + (relative ? x : 0); const py = () => number() + (relative ? y : 0);
    let segment: PdfPathSegment;
    if (upper === "Z") { segment = { kind: "close" }; x = startX; y = startY; command = ""; }
    else if (upper === "M" || upper === "L") {
      const nx = px(); const ny = py(); x = nx; y = ny;
      segment = { kind: upper === "M" ? "move" : "line", x, y };
      if (upper === "M") { startX = x; startY = y; command = relative ? "l" : "L"; }
    } else if (upper === "H") { x = px(); segment = { kind: "line", x, y }; }
    else if (upper === "V") { y = py(); segment = { kind: "line", x, y }; }
    else if (upper === "C" || upper === "S") {
      const x1 = upper === "C" ? px() : previous === "C" || previous === "S" ? 2 * x - controlX : x;
      const y1 = upper === "C" ? py() : previous === "C" || previous === "S" ? 2 * y - controlY : y;
      const x2 = px(); const y2 = py(); const nx = px(); const ny = py();
      segment = { kind: "cubic", x1, y1, x2, y2, x: nx, y: ny }; x = nx; y = ny; controlX = x2; controlY = y2;
    } else if (upper === "Q" || upper === "T") {
      const cx = upper === "Q" ? px() : previous === "Q" || previous === "T" ? 2 * x - controlX : x;
      const cy = upper === "Q" ? py() : previous === "Q" || previous === "T" ? 2 * y - controlY : y;
      const nx = px(); const ny = py();
      segment = { kind: "cubic", x1: x + (cx - x) * 2 / 3, y1: y + (cy - y) * 2 / 3, x2: nx + (cx - nx) * 2 / 3, y2: ny + (cy - ny) * 2 / 3, x: nx, y: ny };
      x = nx; y = ny; controlX = cx; controlY = cy;
    } else throw new SyntaxError(`Unsupported SVG path command ${command}`);
    output.push(segment); previous = upper;
  }
  return output;
}

function matrix(values: number[]): PdfContentNode {
  return { kind: "state-op", operator: "cm", operands: values.map(value => cosNumber(value)) };
}
async function transforms(source: string, signal: AbortSignal): Promise<PdfContentNode[]> {
  const result: PdfContentNode[] = []; let offset = 0;
  while (offset < source.length) {
    while (source[offset]?.trim() === "" || source[offset] === ",") offset++;
    if (offset === source.length) break;
    const open = source.indexOf("(", offset); const close = source.indexOf(")", open);
    if (open < 0 || close < 0) throw new SyntaxError("Invalid SVG transform");
    const name = source.slice(offset, open).trim(); const args = await numbers(source.slice(open + 1, close), signal);
    const a = args[0] ?? 0; const b = args[1] ?? 0;
    if (name === "matrix" && args.length === 6) result.push(matrix(args));
    else if (name === "translate" && args.length >= 1 && args.length <= 2) result.push(matrix([1, 0, 0, 1, a, b]));
    else if (name === "scale" && args.length >= 1 && args.length <= 2) result.push(matrix([a, 0, 0, args[1] ?? a, 0, 0]));
    else if (name === "rotate" && (args.length === 1 || args.length === 3)) {
      const c = Math.cos(a * Math.PI / 180); const s = Math.sin(a * Math.PI / 180); const cy = args[2] ?? 0;
      result.push(matrix([1, 0, 0, 1, b, cy]), matrix([c, s, -s, c, 0, 0]), matrix([1, 0, 0, 1, -b, -cy]));
    } else throw new SyntaxError(`Unsupported SVG transform ${name}`);
    offset = close + 1;
  }
  return result;
}

/** Converts SVG without host fonts or network access; simple PDFs retain vectors. */
async function renderSvgPage(source: string, format: "pdf" | "png", options: SvgRenderOptions, doc: PdfDocument, compositingBounds?: (number[] | undefined)[]): Promise<Uint8Array | undefined> {
  const signal = options.signal ?? new AbortController().signal;
  // XML nodes, prepared copies, styles, path tokens, PDF operators and their
  // serialized forms overlap. Charge a conservative representation allowance
  // before parsing, including user CSS potentially applied to every element.
  const nodes = Math.min(options.maxNodes ?? Infinity, Math.floor(source.length / 3));
  options.onAllocation?.(4096 + source.length * 256 + (options.stylesheet?.length ?? 0) * (nodes + 1) * 16);
  const parser = parseXmlSteps(source, { maxNodes: options.maxNodes ?? Infinity, retainContent: true });
  let parsed = parser.next();
  while (!parsed.done) { await yieldTurn(signal); parsed = parser.next(); }
  await checkSvgElements(parsed.value, options.maxElementBytes ?? Infinity, signal);
  const root = await prepareSvg(parsed.value, options, signal);
  await checkSvgElements(root, options.maxElementBytes ?? Infinity, signal);
  if (root.localName !== "svg") throw new SyntaxError("Expected SVG document");
  const style = svgStyles(root);
  const rootAttrs = attributes(root);
  const box = options.exportId === undefined && rootAttrs.viewBox ? await numbers(rootAttrs.viewBox, signal) : undefined;
  if (box && (box.length !== 4 || box[2]! <= 0 || box[3]! <= 0)) throw new SyntaxError("Invalid SVG viewBox");
  const dpiX = options.dpiX ?? options.dpi ?? 96, dpiY = options.dpiY ?? options.dpi ?? 96;
  if (![dpiX, dpiY].every(value => Number.isFinite(value) && value > 0)) throw new RangeError("Invalid SVG DPI");
  const artwork = await needsArtwork(root, signal, options.maxPixels ?? Infinity, style, format === "pdf", options.onAllocation);
  const rootFontSize = svgLength(rootAttrs["font-size"], 16, dpiY);
  const intrinsicWidth = rootAttrs.width === undefined || rootAttrs.width.endsWith("%") ? undefined : svgLength(rootAttrs.width, 0, dpiX, undefined, rootFontSize);
  const intrinsicHeight = rootAttrs.height === undefined || rootAttrs.height.endsWith("%") ? undefined : svgLength(rootAttrs.height, 0, dpiY, undefined, rootFontSize);
  const needsBounds = options.exportId !== undefined || !box && (intrinsicWidth === undefined || intrinsicHeight === undefined);
  const bounds = needsBounds ? await measureArtwork(root, dpiX, dpiY, signal, options.onAllocation) : undefined;
  if (needsBounds && !bounds) throw new RangeError("SVG has no dimensions");
  const width = bounds?.width ?? intrinsicWidth ?? (box ? intrinsicHeight === undefined ? box[2]! : intrinsicHeight * box[2]! / box[3]! : bounds!.width);
  const height = bounds?.height ?? intrinsicHeight ?? (box ? intrinsicWidth === undefined ? box[3]! : intrinsicWidth * box[3]! / box[2]! : bounds!.height);
  const layout = svgLayout(width, height, options);
  if (compositingBounds) compositingBounds.push(await epsCompositingBounds(root, layout, options, signal, bounds));
  // RGBA surfaces, coverage/compositing scratch, PNG scanlines and encoded
  // output (or PS hex strings) can coexist. Include encoder tables/row scratch.
  options.onAllocation?.(Math.ceil(layout.pageWidth) * Math.ceil(layout.pageHeight) * 64 + 512 * 1024);
  const unitX = format === "pdf" ? 72 / dpiX : 1, unitY = format === "pdf" ? 72 / dpiY : 1;
  const page = doc.addPage([format === "png" ? Math.ceil(layout.pageWidth) : layout.pageWidth * unitX, format === "png" ? Math.ceil(layout.pageHeight) : layout.pageHeight * unitY]);

  if (artwork) {
    const png = await renderArtwork(root, width, height, layout, options.maxPixels ?? Infinity, signal, bounds, options.onAllocation);
    if (format === "png") return png;
    page.drawImage(doc.embedPng(png), { x: 0, y: 0, width: page.width, height: page.height });
    signal.throwIfAborted();
    return;
  }
  const color = (value: string, current = "black") => {
    if (value.trim().toLowerCase() === "currentcolor") value = current;
    const c = parseColor(normalizeColor(value));
    return { r: c.r / 255, g: c.g / 255, b: c.b / 255, alpha: c.a / 255 };
  };
  const alphaStates = cosDict({});
  const paintAlpha = (fill = 1, stroke = 1): PdfContentNode[] => {
    if (fill === 1 && stroke === 1) return [];
    const name = `Alpha${fill}:${stroke}`;
    if (!dictGet(alphaStates, name)) dictSet(alphaStates, name, cosDict({
      Type: cosName("ExtGState"), ca: cosNumber(fill), CA: cosNumber(stroke)
    }));
    dictSet(page.getResourcesDict(), "ExtGState", alphaStates);
    return [{ kind: "state-op", operator: "gs", operands: [cosName(name)] }];
  };
  const viewportWidth = box?.[2] ?? width, viewportHeight = box?.[3] ?? height;
  const diagonal = Math.hypot(viewportWidth, viewportHeight) / Math.SQRT2;
  const visit = async (node: XmlElement, inherited: Record<string, string>): Promise<PdfContentNode[]> => {
    await yieldTurn(signal);
    const own = attributes(node); const a = style(node, inherited);
    if (a.display === "none") return [];
    if (["defs", "title", "desc", "metadata", "style"].includes(node.localName)) return [];
    validateStyle(a);
    if (node !== root && node.localName === "svg") throw new SyntaxError("Unsupported nested SVG viewport");
    const ops: PdfContentNode[] = own.transform ? await transforms(own.transform, signal) : [];
    if (a["stroke-dasharray"]) {
      let dash = a["stroke-dasharray"] === "none" ? [] : await numbers(a["stroke-dasharray"], signal);
      if ((!dash.length && a["stroke-dasharray"] !== "none") || dash.some(value => value < 0)) throw new SyntaxError("Invalid SVG dash array");
      if (dash.length % 2) dash = [...dash, ...dash];
      ops.push({ kind: "state-op", operator: "d", operands: [cosArray(dash.map(value => cosNumber(value))), cosNumber(svgLength(a["stroke-dashoffset"], 0, dpiX))] });
    }
    if (a["stroke-miterlimit"] !== undefined || node === root) {
      const limit = Number(a["stroke-miterlimit"] ?? 4);
      if (!Number.isFinite(limit) || limit < 1) throw new SyntaxError("Invalid SVG stroke-miterlimit");
      ops.push({ kind: "state-op", operator: "M", operands: [cosNumber(limit)] });
    }
    for (const [attribute, operator, choices] of [["stroke-linecap", "J", ["butt", "round", "square"]], ["stroke-linejoin", "j", ["miter", "round", "bevel"]]] as const) {
      if (a[attribute]) {
        const value = choices.indexOf(a[attribute] as never);
        if (value < 0) throw new SyntaxError(`Invalid SVG ${attribute}`);
        ops.push({ kind: "state-op", operator, operands: [cosNumber(value)] });
      }
    }
    const n = (key: string, fallback = 0) => {
      const vertical = ["y", "y1", "y2", "cy", "ry", "height"].includes(key);
      const relative = ["r", "stroke-width"].includes(key) ? diagonal : vertical ? viewportHeight : viewportWidth;
      return svgLength(a[key], fallback, vertical ? dpiY : dpiX, relative, svgLength(a["font-size"], 16, dpiY));
    };
    let segments: PdfPathSegment[] | undefined;
    switch (node.localName) {
      case "svg": case "g": case "a": case "switch": break;
      case "rect": {
        const x = n("x"), y = n("y"), width = n("width"), height = n("height");
        let rx = n("rx", n("ry")), ry = n("ry", n("rx"));
        if (Math.min(width, height, rx, ry) < 0) throw new SyntaxError("Negative SVG rectangle size");
        if (!width || !height) break;
        rx = Math.min(rx, width / 2); ry = Math.min(ry, height / 2);
        if (!rx || !ry) segments = [{ kind: "rect", x, y, width, height }];
        else {
          const right = x + width, bottom = y + height, k = 0.5522847498;
          if (rx < 0 || ry < 0) throw new SyntaxError("Negative SVG radius");
        if (!rx || !ry) break;
        segments = [{ kind: "move", x: x + rx, y }, { kind: "line", x: right - rx, y },
            { kind: "cubic", x1: right - rx + rx * k, y1: y, x2: right, y2: y + ry - ry * k, x: right, y: y + ry },
            { kind: "line", x: right, y: bottom - ry },
            { kind: "cubic", x1: right, y1: bottom - ry + ry * k, x2: right - rx + rx * k, y2: bottom, x: right - rx, y: bottom },
            { kind: "line", x: x + rx, y: bottom },
            { kind: "cubic", x1: x + rx - rx * k, y1: bottom, x2: x, y2: bottom - ry + ry * k, x, y: bottom - ry },
            { kind: "line", x, y: y + ry },
            { kind: "cubic", x1: x, y1: y + ry - ry * k, x2: x + rx - rx * k, y2: y, x: x + rx, y }, { kind: "close" }];
        }
        break;
      }
      case "line": segments = [{ kind: "move", x: n("x1"), y: n("y1") }, { kind: "line", x: n("x2"), y: n("y2") }]; break;
      case "path": segments = await path(a.d ?? "", signal); break;
      case "polygon": case "polyline": {
        const points = await numbers(a.points ?? "", signal); if (points.length % 2) throw new SyntaxError("Invalid SVG points");
        segments = []; for (let i = 0; i < points.length; i += 2) segments.push({ kind: i ? "line" : "move", x: points[i]!, y: points[i + 1]! });
        if (node.localName === "polygon") segments.push({ kind: "close" }); break;
      }
      case "ellipse": case "circle": {
        const x = n("cx"); const y = n("cy"); const rx = n(node.localName === "circle" ? "r" : "rx"); const ry = n(node.localName === "circle" ? "r" : "ry"); const k = 0.5522847498;
        if (rx < 0 || ry < 0) throw new SyntaxError("Negative SVG radius");
        if (!rx || !ry) break;
        segments = [{ kind: "move", x: x + rx, y },
          { kind: "cubic", x1: x + rx, y1: y + ry * k, x2: x + rx * k, y2: y + ry, x, y: y + ry },
          { kind: "cubic", x1: x - rx * k, y1: y + ry, x2: x - rx, y2: y + ry * k, x: x - rx, y },
          { kind: "cubic", x1: x - rx, y1: y - ry * k, x2: x - rx * k, y2: y - ry, x, y: y - ry },
          { kind: "cubic", x1: x + rx * k, y1: y - ry, x2: x + rx, y2: y - ry * k, x: x + rx, y }, { kind: "close" }]; break;
      }
      case "image": {
        if (a.visibility === "hidden" || a.visibility === "collapse") break;
        const data = Uint8Array.from(atob(a.href!.slice(a.href!.indexOf(",") + 1)), character => character.charCodeAt(0));
        const image = a.href!.startsWith("data:image/jpeg;") ? doc.embedJpeg(data) : doc.embedPng(data);
        const width = n("width"), height = n("height"), x = n("x"), y = n("y");
        if (width < 0 || height < 0) throw new SyntaxError("Negative SVG image size");
        if (!width || !height) break;
        const scale = Math.min(width / image.width, height / image.height);
        const drawnWidth = image.width * scale, drawnHeight = image.height * scale;
        page.setContentAst([]);
        page.drawImage(image, { x: x + (width - drawnWidth) / 2, y: 0, width: drawnWidth, height: drawnHeight });
        ops.push({ kind: "graphics-group", ops: [matrix([1, 0, 0, -1, 0, y + (height + drawnHeight) / 2]), ...page.getContentAst()] });
        break;
      }
      case "text": {
        const glyphs = await layoutSvgText(node, a, style, doc, signal);
        for (const [index, glyph] of glyphs.entries()) {
          if (index % 256 === 0) await yieldTurn(signal);
          const a = glyph.style;
          const fill = a.fill !== "none";
          const stroke = !!a.stroke && a.stroke !== "none";
          if ((!fill && !stroke) || a.visibility === "hidden" || a.visibility === "collapse") continue;
          const fillColor = color(a.fill === "none" ? "black" : a.fill ?? "black", a.color);
          const strokeColor = stroke ? color(a.stroke!, a.color) : undefined;
          page.setContentAst([]);
          page.drawText(glyph.text, { x: 0, y: 0, size: glyph.size, font: glyph.font, color: fillColor });
          const text = page.getContentAst();
          for (const group of text) if (group.kind === "graphics-group") {
            for (const entry of group.ops) if (entry.kind === "text-object") entry.commands.unshift({ kind: "render-mode", mode: stroke ? fill ? 2 : 1 : 0 });
          }
          const paint: PdfContentNode[] = paintAlpha(fillColor.alpha, strokeColor?.alpha);
          if (stroke) {
            const c = strokeColor!;
            paint.push({ kind: "state-op", operator: "RG", operands: [c.r, c.g, c.b].map(value => cosNumber(value)) },
              { kind: "state-op", operator: "w", operands: [cosNumber(length(a["stroke-width"], 1))] });
          }
          const angle = glyph.rotation * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
          ops.push({ kind: "graphics-group", ops: [matrix([c * glyph.scale, s * glyph.scale, s, -c, glyph.x, glyph.y]), ...paint, ...text] });
        }
        break;
      }
      default: throw new SyntaxError(`Unsupported SVG element ${node.localName}`);
    }
    if (segments && a.visibility !== "hidden" && a.visibility !== "collapse") {
      const fill = a.fill === "none" || node.localName === "line" ? undefined : color(a.fill ?? "black", a.color);
      const stroke = !a.stroke || a.stroke === "none" ? undefined : color(a.stroke, a.color);
      if (fill || stroke) {
        const filled = fill ? await svgFillPath(segments, signal) : segments;
        page.setContentAst([]);
        if (filled === segments) page.drawPath(segments, { fill, stroke, strokeWidth: n("stroke-width", 1), fillRule: a["fill-rule"] === "evenodd" ? "evenodd" : "nonzero" });
        else {
          if (filled.length) page.drawPath(filled, { fill, fillRule: a["fill-rule"] === "evenodd" ? "evenodd" : "nonzero" });
          if (stroke) page.drawPath(segments, { stroke, strokeWidth: n("stroke-width", 1) });
        }
        ops.push(...paintAlpha(fill?.alpha, stroke?.alpha), ...page.getContentAst());
      }
    }
    const styles = inheritedStyle(a);
    if (node.localName !== "text") for (const child of node.children) ops.push(...await visit(child, styles));
    return [{ kind: "graphics-group", ops }];
  };
  const background: PdfContentNode[] = [];
  if (layout.backgroundColor && layout.backgroundColor !== "none") {
    const fill = color(layout.backgroundColor);
    page.setContentAst([]);
    page.drawPath([{ kind: "rect", x: 0, y: 0, width: page.width, height: page.height }], { fill });
    background.push({ kind: "graphics-group", ops: [...paintAlpha(fill.alpha), ...page.getContentAst()] });
  }
  const ops = await visit(root, {});
  const view: PdfContentNode[] = [];
  if (box) {
    const scale = Math.min(width / box[2]!, height / box[3]!);
    view.push(matrix([scale, 0, 0, scale, (width - box[2]! * scale) / 2 - box[0]! * scale, (height - box[3]! * scale) / 2 - box[1]! * scale]));
  }
  page.setContentAst([...background, { kind: "graphics-group", ops: [
    matrix([unitX, 0, 0, -unitY, 0, page.height]),
    matrix([layout.scaleX, 0, 0, layout.scaleY, layout.left, layout.top]),
    ...(bounds ? [matrix([1, 0, 0, 1, -bounds.x, -bounds.y])] : []),
    ...view, ...ops
  ] }]);
  signal.throwIfAborted();
  if (format === "pdf") return;
  return drainCooperativeSteps(renderDisplayListToPngSteps(page.evaluateDisplayList(), { scale: 1, transparent: true }), signal);
}

/** Renders one SVG, or one page per input for PDF, PS and EPS documents. */
export async function renderSvgDocument(source: string | readonly string[], format: "pdf" | "png" | "ps" | "eps" | "svg", options: SvgRenderOptions = {}): Promise<Uint8Array> {
  const sources = typeof source === "string" ? [source] : source;
  if (!sources.length) throw new SyntaxError("Expected SVG input");
  if (sources.length > 1 && (format === "png" || format === "svg")) throw new SyntaxError(`Multiple inputs are not supported for ${format}`);
  const signal = options.signal ?? new AbortController().signal;
  let remaining = options.maxInputBytes ?? Infinity;
  for (const limit of [remaining, options.maxElementBytes ?? Infinity]) {
    if ((limit !== Infinity && !Number.isSafeInteger(limit)) || limit < 0) throw new RangeError("Invalid SVG byte limit");
  }
  for (const input of sources) {
    await yieldTurn(signal);
    options.onAllocation?.(Math.max(1, input.length * 3));
    remaining = takeSvgBytes(input, remaining, "input");
  }
  if (options.stylesheet !== undefined) {
    options.onAllocation?.(Math.max(1, options.stylesheet.length * 3));
    takeSvgBytes(options.stylesheet, remaining, "input");
  }
  if (options.backgroundColor !== undefined) {
    options.onAllocation?.(Math.max(1, options.backgroundColor.length * 256));
    if (options.backgroundColor === "None") options = { ...options, backgroundColor: "none" };
    else if (options.backgroundColor !== "none" && !lexer.matchType("color", options.backgroundColor).matched) {
      throw new SyntaxError("Invalid SVG background color");
    }
  }
  options.onAllocation?.(4096);
  const doc = PdfDocument.create();
  if (format === "pdf" && options.sourceDateEpoch !== undefined) {
    const epoch = options.sourceDateEpoch;
    const date = new Date(Number(epoch) * 1000);
    if (!epoch || [...epoch].some(char => !"0123456789".includes(char)) || !Number.isFinite(date.getTime()) || date.getUTCFullYear() > 9999) throw new SyntaxError("Invalid SOURCE_DATE_EPOCH");
    const stamp = [date.getUTCFullYear().toString().padStart(4, "0"), ...[date.getUTCMonth() + 1, date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()].map(value => value.toString().padStart(2, "0"))].join("");
    doc.cos.infoRef = doc.cos.allocateObject(cosDict({ CreationDate: cosString(`D:${stamp}Z`) }));
  }
  const compositingBounds: (number[] | undefined)[] = [];
  for (const input of sources) {
    const png = await renderSvgPage(input, format === "png" ? "png" : "pdf", { ...options, signal }, doc, format === "eps" ? compositingBounds : undefined);
    if (png) return png;
  }
  if (format === "pdf") {
    if (options.keepImageData === false) for (const [number, object] of doc.cos.objects) {
      await yieldTurn(signal);
      const stream = object.value;
      if (stream.kind !== "stream") continue;
      const subtype = dictGet(stream.dict, "Subtype");
      if (subtype?.kind !== "name" || subtype.decoded !== "Image") continue;
      // Decode JPEG samples too; the general stream reader preserves DCT bytes.
      const pixels = decodeStreamObject(stream, doc.cos.maxDecompressedBytes, node => doc.cos.resolve(node), false, doc.cos.memory, true);
      dictDelete(stream.dict, "Filter"); dictDelete(stream.dict, "DecodeParms");
      doc.cos.setObject(number, cosStream(pixels, { dict: stream.dict, compress: false }));
    }
    return drainCooperativeSteps(doc.saveSteps(), signal);
  }
  const encoder = new TextEncoder();
  if (format === "svg") return encoder.encode(await drainCooperativeSteps(renderDisplayListToSvgSteps(doc.getPage(0).evaluateDisplayList(), { dimensionUnit: "pt", transparent: true }), signal));
  const pages = doc.getPages();
  const width = pages.reduce((max, page) => Math.max(max, page.width), 0);
  const height = pages.reduce((max, page) => Math.max(max, page.height), 0);
  let documentBounds = [0, 0, Math.ceil(width), Math.ceil(height)];
  let painted = false;
  let output = "";
  for (const [index, page] of pages.entries()) {
    await yieldTurn(signal);
    const display = page.evaluateDisplayList();
    let native = true;
    for (const operation of display.operations ?? []) {
      const steps = canEncodePostscriptPaintSteps(operation, signal);
      let step = steps.next();
      while (!step.done) { if (step.value instanceof Promise) await step.value; await yieldTurn(signal); step = steps.next(); }
      if (!step.value) { native = false; break; }
    }
    let bounds = [0, 0, Math.ceil(page.width), Math.ceil(page.height)];
    if (format === "eps") {
      bounds = await epsBounds(display, native, options, signal, compositingBounds[index]);
      if (bounds[2]! > bounds[0]! && bounds[3]! > bounds[1]!) {
        documentBounds = painted ? [Math.min(documentBounds[0]!, bounds[0]!), Math.min(documentBounds[1]!, bounds[1]!), Math.max(documentBounds[2]!, bounds[2]!), Math.max(documentBounds[3]!, bounds[3]!)] : bounds;
        painted = true;
      } else if (!painted) documentBounds = bounds;
    }
    output += `%%Page: ${index + 1} ${index + 1}\n%%PageBoundingBox: ${bounds.join(" ")}\n`;
    if (format === "ps") output += `<< /PageSize [${page.width} ${page.height}] >> setpagedevice\n`;
    output += "gsave\n";
    if (native) {
      for (const operation of display.operations ?? []) for (const chunk of encodePostscriptPaintSteps(operation, signal)) {
        if (typeof chunk === "string") output += chunk;
        else await chunk;
        await yieldTurn(signal);
      }
    } else {
      // PostScript has no alpha: composite on white, as Cairo does.
      const bitmap = await drainCooperativeSteps(renderDisplayListToBitmapSteps(display, { dpiX: options.dpiX ?? options.dpi ?? 96, dpiY: options.dpiY ?? options.dpi ?? 96 }), signal);
      output += `${page.width} ${page.height} scale\n${bitmap.width} ${bitmap.height} 8 [${bitmap.width} 0 0 -${bitmap.height} 0 ${bitmap.height}]\n{currentfile 3 string readhexstring pop} false 3 colorimage\n`;
      // One cooperative batch: 1024 RGB pixels, with a newline every 32 pixels.
      const buffer = new Uint8Array(1024 * 6 + 32);
      const decoder = new TextDecoder();
      const hex = "0123456789abcdef";
      for (let start = 0; start < bitmap.data.length; start += 4096) {
        await yieldTurn(signal);
        const end = Math.min(start + 4096, bitmap.data.length);
        let size = 0;
        for (let at = start; at < end; at += 4) {
          for (let channel = 0; channel < 3; channel++) {
            const value = bitmap.data[at + channel]!;
            buffer[size++] = hex.charCodeAt(value >>> 4);
            buffer[size++] = hex.charCodeAt(value & 15);
          }
          if (at % 128 === 124) buffer[size++] = 10;
        }
        output += decoder.decode(buffer.subarray(0, size));
      }
      output += "\n";
    }
    output += "grestore\nshowpage\n";
  }
  signal.throwIfAborted();
  return encoder.encode(`%!PS-Adobe-3.0${format === "eps" ? " EPSF-3.0" : ""}\n%%Pages: ${pages.length}\n%%BoundingBox: ${documentBounds.join(" ")}\n%%LanguageLevel: 2\n%%EndComments\n` + output + "%%Trailer\n%%EOF\n");
}
