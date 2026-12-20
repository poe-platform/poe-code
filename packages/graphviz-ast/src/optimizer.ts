import { optimize } from "svgo/browser";
import { parseXml } from "./xml.js";

export interface OptimizeSvgOptions {
  precision?: number;
  pretty?: boolean;
  indent?: number;
}

export function optimizeSvg(source: string, options: OptimizeSvgOptions = {}): string {
  const precision = options.precision ?? 3;
  if (!Number.isInteger(precision) || precision < 0 || precision > 15)
    throw new RangeError("precision must be an integer from 0 to 15");
  const indent = options.indent ?? 2;
  if (!Number.isInteger(indent) || indent < 0 || indent > 16)
    throw new RangeError("indent must be an integer from 0 to 16");
  const chunks: string[] = [];
  let offset = 0;
  const root = parseXml(source, (start, end) => {
    chunks.push(source.slice(offset, start));
    offset = end;
  });
  chunks.push(source.slice(offset));
  if (root.name !== "svg") throw new SyntaxError("Expected SVG root");
  // Retain the XML nesting limit and discard DTDs before SVGO can expand entities.
  try {
    return optimize(chunks.join(""), {
      floatPrecision: precision,
      js2svg: { pretty: options.pretty ?? false, indent }
    }).data;
  } catch (error) {
    if (error instanceof Error && error.name === "SvgoParserError")
      throw new SyntaxError(error.message, { cause: error });
    throw error;
  }
}
