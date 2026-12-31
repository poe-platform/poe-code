import type { GeometryBudget } from "./geometry-budget.js";
import type { Region } from "./mesh.js";
import { namedColors } from "./named-colors.js";
import { textRegion } from "./text.js";

export interface PdfOptions {
  paperSize?: "a6" | "a5" | "a4" | "a3" | "letter" | "legal" | "tabloid";
  orientation?: "portrait" | "landscape" | "auto";
  showFilename?: boolean;
  filename?: string;
  showScale?: boolean;
  showScaleMessage?: boolean;
  showGrid?: boolean;
  gridSize?: number;
  addMetadata?: boolean;
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  fill?: boolean;
  fillColor?: string;
  stroke?: boolean;
  strokeColor?: string;
  strokeWidth?: number;
}

const papers = { a6: [298,420], a5: [420,595], a4: [595,842], a3: [842,1191], letter: [612,792], legal: [612,1008], tabloid: [792,1224] } as const;
const pointsPerMillimeter = 72 / 25.4;

function number(value: number): string {
  if (!Number.isFinite(value)) throw new RangeError("non-finite PDF coordinate");
  const fixed = value.toFixed(8);
  // PDF numbers cannot use scientific notation, even for off-page coordinates.
  if (fixed.includes("e")) {
    const [mantissa, exponent] = fixed.split("e"), digits = mantissa!.replace(".", "");
    return digits + "0".repeat(Number(exponent) - (mantissa!.includes(".") ? mantissa!.length - mantissa!.indexOf(".") - 1 : 0));
  }
  return fixed.includes(".") ? fixed.replace(/0+$/, "").replace(/\.$/, "") : fixed;
}

function color(value: string): string {
  let hex = namedColors[value.toLowerCase()] ?? value;
  if (hex.length === 4 && hex.startsWith("#")) hex = "#" + [...hex.slice(1)].map(c => c + c).join("");
  if (hex.length !== 7 || hex[0] !== "#" || [...hex.slice(1)].some(c => !"0123456789abcdefABCDEF".includes(c))) throw new TypeError("invalid PDF color");
  return [1,3,5].map(i => number(Number.parseInt(hex.slice(i, i + 2), 16) / 255)).join(" ");
}

export function* exportPdf(region: Region, options: PdfOptions, maximum: number, budget: GeometryBudget): Generator<void, Uint8Array> {
  const paper = options.paperSize ?? "a4", orientation = options.orientation ?? "portrait";
  if (!Object.hasOwn(papers, paper)) throw new TypeError("invalid PDF paper size");
  if (!["portrait", "landscape", "auto"].includes(orientation)) throw new TypeError("invalid PDF orientation");
  const grid = options.gridSize ?? 10, strokeWidth = options.strokeWidth ?? 0.35;
  if (!Number.isFinite(grid) || grid < 1 || grid > 100) throw new RangeError("PDF gridSize must be between 1 and 100 millimeters");
  if (!Number.isFinite(strokeWidth) || strokeWidth < 0 || strokeWidth > 999) throw new RangeError("PDF strokeWidth must be between 0 and 999 millimeters");
  const fillColor = color(options.fillColor ?? "black"), strokeColor = color(options.strokeColor ?? "black");
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const contour of region.contours) for (const [x, y] of contour) {
    if (budget.step()) yield;
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RangeError("non-finite PDF coordinate");
    minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  if (minX === Infinity) minX = minY = maxX = maxY = 0;
  let [width, height]: [number, number] = [...papers[paper]];
  if (orientation === "landscape" || orientation === "auto" && maxX - minX > maxY - minY) [width, height] = [height, width];
  // Native PDF uses whole-millimeter enclosing bounds, an integer-point
  // extent, and then truncates the resulting center in page coordinates.
  const originX = width / 2 - Math.trunc(Math.floor(minX) * pointsPerMillimeter + Math.trunc((Math.ceil(maxX) - Math.floor(minX)) * pointsPerMillimeter) / 2);
  // Its downward-facing page Y conversion rounds the lower bound up and
  // the upper bound down, unlike X. Retain that behavior for print placement.
  const originY = height / 2 - Math.trunc(Math.ceil(minY) * pointsPerMillimeter + Math.trunc((Math.floor(maxY) - Math.ceil(minY)) * pointsPerMillimeter) / 2);
  let parts: string[] = [], size = 0;
  const write = (text: string): void => {
    if (text.length > maximum - size) throw new RangeError("output byte limit exceeded");
    size += text.length; parts.push(text);
  };
  write(`q\n${fillColor} rg\n${strokeColor} RG\n${number(strokeWidth * pointsPerMillimeter)} w\n`);
  for (const contour of region.contours) {
    for (const [i, [x, y]] of contour.entries()) {
      if (budget.step()) yield;
      write(`${number(x * pointsPerMillimeter + originX)} ${number(y * pointsPerMillimeter + originY)} ${i ? "l" : "m"}\n`);
    }
    if (contour.length) write("h\n");
  }
  // PDF's zero-width stroke is a visible hairline; OpenSCAD suppresses it.
  const stroke = options.stroke !== false && strokeWidth > 0;
  write(options.fill ? stroke ? "B*\n" : "f*\n" : stroke ? "S\n" : "n\n");
  write("Q\n");
  const text = (value: string, x: number, y: number, fontSize: number): void => {
    const escaped = value.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
    write(`BT /F1 ${fontSize} Tf 1 0 0 1 ${number(x)} ${number(y)} Tm (${escaped}) Tj ET\n`);
  };
  if (options.showGrid || options.showScale !== false) {
    write("q\n0.36 w\n");
    if (options.showScale !== false) write(`0.4 G\n30 30 m 30 ${height - 30} l S\n30 30 m ${width - 30} 30 l S\n`);
    // Enumerate page-visible ticks; distant models must not cause unbounded loops.
    for (const drawingGrid of [true, false]) {
      if (drawingGrid ? !options.showGrid : options.showScale === false) continue;
      for (const [extent, origin, horizontal] of [[width, originX, true], [height, originY, false]] as const) {
        const interval = (drawingGrid ? grid : 10) * pointsPerMillimeter;
        const first = Math.ceil((30 - origin) / interval);
        const count = Math.ceil((extent - 60) / interval) + 1;
        for (let tick = 0; tick < count; tick++) {
          if (budget.step()) yield;
          const index = first + tick, position = origin + index * interval;
          if (position < 30 || position > extent - 30) continue;
          if (drawingGrid) write(horizontal ? `0.85 G\n${number(position)} 30 m ${number(position)} ${height - 30} l S\n` : `0.85 G\n30 ${number(position)} m ${width - 30} ${number(position)} l S\n`);
          else {
            write(horizontal ? `0.4 G\n${number(position)} 30 m ${number(position)} ${number(30 - 5 * pointsPerMillimeter)} l S\n` : `0.4 G\n30 ${number(position)} m ${number(30 - 5 * pointsPerMillimeter)} ${number(position)} l S\n`);
            if (index % 2 === 0) {
              write("0.4 g\n");
              text(number(index * 10), horizontal ? position + 1 : 30 - 5 * pointsPerMillimeter, horizontal ? 18 : position + 3, 6);
            }
          }
        }
      }
    }
    if (options.showScale !== false && options.showScaleMessage !== false) {
      write("0.4 g\n");
      text("Scale is to calibrate actual printed dimension. Check both X and Y. Measure between tick 0 and last tick", 31, 31, 5);
    }
    write("Q\n");
  }
  if (options.showFilename && options.filename) {
    let ascii = true;
    for (const c of options.filename) {
      if (budget.step()) yield;
      ascii &&= c >= " " && c <= "~";
    }
    if (options.filename.length > maximum) throw new RangeError("output byte limit exceeded");
    if (ascii) text(options.filename, 30, height - 20, 8);
    else {
      // Convert the text engine's 100/72 em scale to an eight-point PDF label.
      const label = yield* textRegion({ text: options.filename, size: 8 * 72 / 100, spacing: 1, halign: "left", valign: "baseline", direction: "ltr", font: "Liberation Sans", script: "", language: "", quality: [32,12,2] }, [], budget);
      for (const contour of label.contours) {
        for (const [i, [x, y]] of contour.entries()) {
          if (budget.step()) yield;
          write(`${number(30 + x)} ${number(height - 20 + y)} ${i ? "l" : "m"}\n`);
        }
        if (contour.length) write("h\n");
      }
      write("f*\n");
    }
  }
  const content = parts, contentSize = size; parts = []; size = 0;
  const offsets = [0];
  const object = (id: number, value: string): void => { offsets[id] = size; write(`${id} 0 obj\n${value}\nendobj\n`); };
  write("%PDF-1.4\n");
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  object(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`);
  offsets[4] = size; write(`4 0 obj\n<< /Length ${contentSize} >>\nstream\n`);
  for (const part of content) { if (budget.step()) yield; write(part); }
  write("endstream\nendobj\n");
  object(5, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  if (options.addMetadata !== false) {
    offsets[6] = size; write("6 0 obj\n<< /Producer (Independent OpenSCAD engine)");
    for (const [key, value] of [["Title", options.title ?? options.filename], ["Author", options.author], ["Subject", options.subject], ["Keywords", options.keywords]] as const) {
      if (value === undefined) continue;
      write(` /${key} <FEFF`);
      for (let i = 0; i < value.length; i++) {
        if (budget.step()) yield;
        write(value.charCodeAt(i).toString(16).padStart(4, "0").toUpperCase());
      }
      write(">");
    }
    write(" >>\nendobj\n");
  }
  const xref = size; write(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (const offset of offsets.slice(1)) write(`${String(offset).padStart(10, "0")} 00000 n \n`);
  write(`trailer\n<< /Size ${offsets.length} /Root 1 0 R${options.addMetadata !== false ? " /Info 6 0 R" : ""} >>\nstartxref\n${xref}\n%%EOF\n`);
  const output = new Uint8Array(size), encoder = new TextEncoder(); let offset = 0;
  for (const part of parts) { if (budget.step()) yield; const bytes = encoder.encode(part); output.set(bytes, offset); offset += bytes.length; }
  return output;
}
