import { isHtmlId, maxNesting, type Attributes } from "./dot.js";
import { htmlLabel } from "./html-label.js";
import { finite } from "./numbers.js";
/** Relative advance widths for the default Times-like font; CJK and emoji use an em. */
export function textWidth(text: string, size: number, font = "Times-Roman"): number {
  let width = 0;
  const mono = font.toLowerCase().includes("mono") || font.toLowerCase().includes("courier");
  const sans =
    font.toLowerCase().includes("arial") ||
    font.toLowerCase().includes("helvetica") ||
    font.toLowerCase().includes("sans");
  for (const c of text) {
    let advance = 0.5;
    if (mono) advance = 0.6;
    else if (" ilI.,'!:;|".includes(c)) advance = 0.278;
    else if ("mwMW@%&".includes(c)) advance = c === "W" || c === "M" ? 0.944 : 0.778;
    else if (c >= "A" && c <= "Z") advance = 0.667;
    else if (c.codePointAt(0)! >= 0x2e80) advance = 1;
    else if ("frt()[]".includes(c)) advance = 0.333;
    else if (sans) advance = 0.556;
    width = finite(width + advance * size);
  }
  return width;
}
export function numeric(value: string | undefined, fallback: number, min = 0): number {
  const n = Number(value);
  return value !== undefined && value.trim() !== "" && Number.isFinite(n) && n >= min
    ? n
    : fallback;
}
export function pair(value: string | undefined, fallback: number): [number, number] {
  const parts = value?.split(",");
  const x = numeric(parts?.[0], fallback);
  return [x, numeric(parts?.[1], x)];
}
export function labelLines(label: string, id = "", html = false): string[] {
  if (html) {
    let text = "";
    let i = 1;
    while (i < label.length - 1) {
      if (label[i] === "<") {
        const end = label.indexOf(">", i + 1);
        if (end < 0) break;
        const tag = label
          .slice(i + 1, end)
          .toLowerCase()
          .trim();
        if (tag.startsWith("br") || tag === "/tr") text += "\n";
        else if (tag === "/td") text += " ";
        i = end + 1;
      } else text += label[i++]!;
    }
    return decodeEntities(text).trim().split("\n");
  }
  return labelTextLines(label, id).map((line) => line.text);
}
export function labelTextLines(label: string, id = ""): { text: string; anchor: string }[] {
  const lines: { text: string; anchor: string }[] = [];
  let text = "";
  for (let i = 0; i < label.length; i++) {
    let terminator = label[i] === "\n" ? "n" : "";
    if (label[i] === "\\" && i + 1 < label.length) {
      const escaped = label[++i]!;
      if (escaped === "n" || escaped === "l" || escaped === "r") terminator = escaped;
      else text += escaped === "N" ? id : escaped === "\\" ? "\\" : "\\" + escaped;
    } else if (!terminator) text += label[i];
    if (terminator) {
      lines.push({
        text,
        anchor: terminator === "l" ? "start" : terminator === "r" ? "end" : "middle"
      });
      text = "";
    }
  }
  if (text || !lines.length) lines.push({ text, anchor: "middle" });
  return lines;
}

export function decodeEntities(text: string): string {
  let result = "";
  let end = -1;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "&") {
      result += text[i];
      continue;
    }
    if (end <= i) end = text.indexOf(";", i + 1);
    if (end < 0) return result + text.slice(i);
    // A nested ampersand starts the next candidate; never copy overlapping suffixes.
    let next = i + 1;
    while (next < end && text[next] !== "&") next++;
    const name = text.slice(i + 1, next);
    const known: Record<string, string> = {
      amp: "&",
      lt: "<",
      gt: ">",
      quot: '"',
      apos: "'",
      nbsp: " "
    };
    let value = next === end ? known[name] : undefined;
    // Preserve parseInt's existing hexadecimal prefix handling, even before an ampersand.
    if (name.startsWith("#x") || (next === end && name.startsWith("#"))) {
      const n = name.startsWith("#x") ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
      if (Number.isInteger(n) && n > 0 && n <= 0x10ffff) value = String.fromCodePoint(n);
    }
    if (value === undefined) {
      result += text.slice(i, next);
      i = next - 1;
    } else {
      result += value;
      i = end;
    }
  }
  return result;
}
export interface RecordField {
  label: string;
  port?: string;
  children?: RecordField[];
}
export function recordFields(label: string): RecordField[] {
  let i = 0;
  const parse = (depth: number): RecordField[] => {
    const fields: RecordField[] = [];
    let text = "";
    let port: string | undefined;
    const flush = () => {
      fields.push({ label: text.trim(), ...(port !== undefined ? { port } : {}) });
      text = "";
      port = undefined;
    };
    while (i < label.length) {
      const c = label[i++]!;
      if (c === "\\" && i < label.length) text += label[i++]!;
      else if (c === "{") {
        if (text || port) flush();
        if (depth >= maxNesting) throw new SyntaxError(`Record nesting exceeds ${maxNesting}`);
        fields.push({ label: "", children: parse(depth + 1) });
      } else if (c === "}") {
        if (text || port || !fields.length) flush();
        return fields;
      } else if (c === "|") {
        if (text || port || !fields.length) flush();
      } else if (c === "<") {
        const end = label.indexOf(">", i);
        if (end >= 0) {
          port = label.slice(i, end);
          i = end + 1;
        } else text += c;
      } else text += c;
    }
    if (text || port || !fields.length) flush();
    return fields;
  };
  return parse(0);
}
/** Measure a resolved label with the same font and HTML bounds used by layout. */
export function labelSize(a: Attributes): { width: number; height: number } {
  if (a.label !== undefined && isHtmlId(a, "label", a.label)) {
    const { width, height } = htmlLabel(a.label, a);
    return { width, height };
  }
  const size = numeric(a.fontsize, 14, 1);
  const lines = labelLines(a.label ?? "");
  return {
    width: Math.max(...lines.map((line) => textWidth(line, size, a.fontname)), 0),
    height: a.label ? finite(lines.length * size * 1.2) : 0
  };
}
/** Shape defaults apply only when the node has no explicit peripheries. */
export function nodePeripheries(a: Attributes): number {
  if (a.shape === "record" || a.shape === "Mrecord") return 1;
  if (a.shape === "none" || a.shape === "plaintext" || a.shape === "plain") return 0;
  const fallback = a.shape === "doublecircle" || a.shape === "doubleoctagon" ? 2 : a.shape === "tripleoctagon" ? 3 : 1;
  const count = Math.floor(numeric(a.peripheries, fallback));
  if (count > 256) throw new RangeError("DOT node exceeds 256 peripheries");
  return count;
}
export function nodeSize(id: string, attributes: Attributes, horizontal: boolean): [number, number] {
  const size = numeric(attributes.fontsize, 14, 1);
  const shape = attributes.shape ?? "ellipse";
  const lines = labelLines(attributes.label ?? id, id, isHtmlId(attributes, "label", attributes.label));
  const [mx, my] = shape === "plain" ? [0, 0] : pair(attributes.margin, 0.11);
  let width =
    Math.max(...lines.map((line) => textWidth(line, size, attributes.fontname)), 0) + mx * 144;
  let height = lines.length * size * 1.2 + my * 144;
  if (shape === "record" || shape === "Mrecord") {
    const measure = (fields: RecordField[], horizontal: boolean): [number, number] => {
      let width = 0, height = 0;
      for (const field of fields) {
        const lines = labelLines(field.label, id);
        const [w, h] = field.children ? measure(field.children, !horizontal) : [
          Math.max(...lines.map(line => textWidth(line, size, attributes.fontname)), 0) + mx * 144,
          lines.length * size * 1.2 + my * 144
        ];
        width = Math.max(width, w);
        height = Math.max(height, h);
      }
      // Rendering and ports divide each group into equal-sized cells.
      return [finite(width * (horizontal ? fields.length : 1)), finite(height * (horizontal ? 1 : fields.length))];
    };
    [width, height] = measure(recordFields(attributes.label ?? id), horizontal);
  }
  const label = attributes.label ?? id;
  if (isHtmlId(attributes, "label", attributes.label) && shape !== "record" && shape !== "Mrecord") {
    const box = htmlLabel(label, attributes);
    width = box.width + mx * 144;
    height = box.height + my * 144;
  }
  if (shape === "ellipse" || shape === "oval" || shape === "diamond") {
    width *= Math.SQRT2;
    height *= Math.SQRT2;
  }
  if (shape === "triangle" || shape === "invtriangle") {
    // A centered rectangle fits within the middle third of a triangle.
    width *= 3;
    height *= 3;
  }
  if (shape !== "plain") {
    width = Math.max(
      width,
      numeric(attributes.width, shape === "plaintext" || shape === "none" ? 0 : 0.75) * 72
    );
    height = Math.max(
      height,
      numeric(attributes.height, shape === "plaintext" || shape === "none" ? 0 : 0.5) * 72
    );
    if (attributes.fixedsize === "true") {
      width = numeric(attributes.width, 0.75) * 72;
      height = numeric(attributes.height, 0.5) * 72;
    }
  }
  if (shape === "circle" || shape === "doublecircle" || shape === "square") width = height = Math.max(width, height);
  const extra = Math.max(0, nodePeripheries(attributes) - 1) * 8;
  return [finite(Math.max(1, width) + extra), finite(Math.max(1, height) + extra)];
}
