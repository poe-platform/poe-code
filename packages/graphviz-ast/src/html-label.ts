import { graphvizColor } from "./colors.js";
import type { LayoutNode } from "./layout.js";
import type { Attributes } from "./dot.js";
import { decodeEntities, numeric, textWidth } from "./metrics.js";
import { finite } from "./numbers.js";
import { escapeXml, hyperlink, parseXml, type Element } from "./xml.js";

interface Box {
  width: number;
  height: number;
  render: (x: number, y: number) => string;
}
interface Font {
  size: number;
  face: string;
  color: string;
  bold?: boolean;
  italic?: boolean;
  decoration?: string;
}

/** Measure and draw the same HTML label tree so padding, styles and cells survive layout. */
export function htmlLabel(label: string, attributes: Attributes, ports?: LayoutNode["ports"]): Box {
  const root = parseXml(`<label>${label.slice(1, -1)}</label>`);
  const font: Font = {
    size: numeric(attributes.fontsize, 14, 1),
    face: attributes.fontname ?? "Times,serif",
    color: attributes.fontcolor ?? "black"
  };
  const attrs = (element: Element): Attributes =>
    Object.fromEntries(
      Object.entries(element.attributes).map(([key, value]) => [
        key.toLowerCase(),
        decodeEntities(value)
      ])
    );
  const inline = (children: (Element | string)[], inherited: Font): Box => {
    const lines: Box[][] = [[]];
    const visit = (child: Element | string, current: Font): void => {
      if (typeof child === "string") {
        const value = decodeEntities(
          child.split("\n").join("").split("\r").join("").split("\t").join("")
        );
        if (!value) return;
        const width = finite(textWidth(value, current.size, current.face) * (current.bold ? 1.08 : 1));
        lines.at(-1)!.push({
          width,
          height: finite(current.size * 1.2),
          render: (x, y) => ports ? "" :
            `<text xml:space="preserve" text-anchor="middle" x="${finite(x + width / 2)}" y="${finite(y + current.size * 0.95)}" textLength="${width}" lengthAdjust="spacingAndGlyphs" font-family="${escapeXml(current.face)}" font-size="${current.size}" fill="${escapeXml(graphvizColor(current.color, attributes.colorscheme))}"${current.bold ? ' font-weight="bold"' : ""}${current.italic ? ' font-style="italic"' : ""}${current.decoration ? ` text-decoration="${current.decoration}"` : ""}>${escapeXml(value)}</text>`
        });
        return;
      }
      const tag = child.name.toLowerCase();
      if (tag === "br") {
        lines.push([]);
        return;
      }
      if (tag === "table") {
        lines.at(-1)!.push(table(child, current));
        return;
      }
      const a = attrs(child);
      const next = { ...current };
      if (tag === "b") next.bold = true;
      else if (tag === "i") next.italic = true;
      else if (tag === "u") next.decoration = "underline";
      else if (tag === "s") next.decoration = "line-through";
      else if (tag === "font") {
        next.size = numeric(a["point-size"], current.size, 1);
        next.face = a.face ?? current.face;
        next.color = a.color ?? current.color;
      } else if (tag === "sub" || tag === "sup") {
        const box = inline(child.children, { ...current, size: current.size * 0.8 });
        lines.at(-1)!.push({
          ...box,
          height: current.size * 1.2,
          render: (x, y) =>
            box.render(x, y + (tag === "sub" ? current.size * 0.3 : -current.size * 0.2))
        });
        return;
      } else throw new SyntaxError(`Unsupported DOT HTML tag: ${child.name}`);
      for (const item of child.children) visit(item, next);
    };
    for (const child of children) visit(child, inherited);
    const widths = lines.map((line) => line.reduce((sum, box) => sum + box.width, 0));
    const width = Math.max(0, ...widths);
    const heights = lines.map((line) =>
      Math.max(inherited.size * 1.2, ...line.map((box) => box.height))
    );
    return {
      width: finite(width),
      height: finite(heights.reduce((sum, h) => sum + h, 0)),
      render: (left, top) => {
        let y = top;
        return lines
          .map((line, i) => {
            const height = heights[i]!;
            let x = left + (width - widths[i]!) / 2;
            const content = line
              .map((box) => {
                const result = box.render(x, y + (height - box.height) / 2);
                x += box.width;
                return result;
              })
              .join("");
            y += height;
            return content;
          })
          .join("");
      }
    };
  };
  const table = (element: Element, current: Font): Box => {
    const a = attrs(element);
    const elements = (children: (Element | string)[], name: string) =>
      children.flatMap((child) => {
        if (typeof child === "string" && !child.trim()) return [];
        if (typeof child === "string" || child.name.toLowerCase() !== name)
          throw new SyntaxError(`Expected DOT HTML ${name}`);
        return [child];
      });
    const rows = elements(element.children, "tr");
    const border = numeric(a.border, 1),
      spacing = numeric(a.cellspacing, 2);
    const cells = rows.flatMap((row, r) =>
      elements(row.children, "td").map((cell) => ({ cell, r }))
    );
    const occupied: boolean[][] = [];
    const widths: number[] = [],
      heights = rows.map(() => 0);
    const measured = cells.map(({ cell, r }) => {
      const ca = attrs(cell);
      const span = (value: string | undefined) => {
        const n = numeric(value, 1, 1);
        if (!Number.isInteger(n) || n > 256) throw new RangeError("DOT HTML cell span exceeds 256");
        return n;
      };
      const columns = span(ca.colspan),
        rowSpan = span(ca.rowspan);
      if (r + rowSpan > rows.length) throw new SyntaxError("DOT HTML rowspan exceeds table rows");
      let c = 0;
      while (occupied[r]?.[c]) c++;
      if ((c + columns) * rows.length > 65536)
        throw new RangeError("DOT HTML table exceeds 65536 cells");
      for (let y = r; y < r + rowSpan; y++) {
        occupied[y] ??= [];
        for (let x = c; x < c + columns; x++) {
          if (occupied[y]![x]) throw new SyntaxError("Overlapping DOT HTML cells");
          occupied[y]![x] = true;
        }
      }
      const box = inline(cell.children, current);
      const padding = numeric(ca.cellpadding ?? a.cellpadding, 2);
      const cellBorder = numeric(ca.border ?? a.cellborder, 1);
      const width = finite(Math.max(numeric(ca.width, 0), box.width + 2 * (padding + cellBorder)));
      const height = finite(Math.max(numeric(ca.height, 0), box.height + 2 * (padding + cellBorder)));
      for (let x = c; x < c + columns; x++)
        widths[x] = Math.max(widths[x] ?? 0, (width - spacing * (columns - 1)) / columns);
      for (let y = r; y < r + rowSpan; y++)
        heights[y] = Math.max(heights[y]!, (height - spacing * (rowSpan - 1)) / rowSpan);
      return { ca, r, c, columns, rowSpan, box, padding, cellBorder };
    });
    const width = Math.max(
      numeric(a.width, 0),
      widths.reduce((sum, w) => sum + w, 0) + spacing * (widths.length + 1) + 2 * border
    );
    const height = Math.max(
      numeric(a.height, 0),
      heights.reduce((sum, h) => sum + h, 0) + spacing * (rows.length + 1) + 2 * border
    );
    const rect = (x: number, y: number, w: number, h: number, b: number, values: Attributes) =>
      `<rect x="${finite(x)}" y="${finite(y)}" width="${finite(w)}" height="${finite(h)}" fill="${escapeXml(graphvizColor(values.bgcolor ?? "none", attributes.colorscheme))}" stroke="${b ? escapeXml(graphvizColor(values.color ?? a.color ?? "black", attributes.colorscheme)) : "none"}" stroke-width="${b}"/>`;
    const xs = [border + spacing],
      ys = [border + spacing];
    for (const w of widths) xs.push(xs.at(-1)! + w + spacing);
    for (const h of heights) ys.push(ys.at(-1)! + h + spacing);
    return {
      width: finite(width),
      height: finite(height),
      render: (left, top) =>
        (ports ? "" : hyperlink(rect(left, top, width, height, border, a), a)) +
        measured
          .map(({ ca, r, c, columns, rowSpan, box, padding, cellBorder }) => {
            const x = left + xs[c]!;
            const y = top + ys[r]!;
            const w = xs[c + columns]! - xs[c]! - spacing;
            const h = ys[r + rowSpan]! - ys[r]! - spacing;
            if (ports && ca.port !== undefined)
              ports[ca.port] = { x: x + w / 2, y: y + h / 2, width: w, height: h, inset: border + spacing };
            const dx =
              ca.align?.toLowerCase() === "left"
                ? padding + cellBorder
                : ca.align?.toLowerCase() === "right"
                  ? w - box.width - padding - cellBorder
                  : (w - box.width) / 2;
            const dy =
              ca.valign?.toLowerCase() === "top"
                ? padding + cellBorder
                : ca.valign?.toLowerCase() === "bottom"
                  ? h - box.height - padding - cellBorder
                  : (h - box.height) / 2;
            if (ports) return box.render(x + dx, y + dy);
            return (
              hyperlink(rect(x, y, w, h, cellBorder, ca), ca) +
              hyperlink(box.render(x + dx, y + dy), ca)
            );
          })
          .join("")
    };
  };
  return inline(root.children, font);
}
