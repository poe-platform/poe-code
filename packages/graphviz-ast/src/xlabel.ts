import type { LayoutEdge, LayoutNode, Point } from "./layout.js";
import { htmlLabel } from "./html-label.js";
import { isHtmlId } from "./dot.js";
import { finite } from "./numbers.js";
import { labelLines, numeric, textWidth } from "./metrics.js";

export interface ExternalLabel extends Point {
  width: number;
  height: number;
}

export function placeExternalLabels(
  nodes: LayoutNode[],
  edges: LayoutEdge[],
  occupied: ExternalLabel[],
  maxOutputBytes: number
): ExternalLabel[] {
  const owners = [...nodes, ...edges];
  let bytes = 0;
  // Count repeated defaults and node-name substitutions before expanding text.
  const count = (value: string) => {
    for (const c of value) {
      const code = c.codePointAt(0)!;
      bytes +=
        c === '"'
          ? 6
          : c === "&"
            ? 5
            : c === "<" || c === ">"
              ? 4
              : code < 0x80
                ? 1
                : code < 0x800
                  ? 2
                  : code < 0x10000
                    ? 3
                    : 4;
      if (bytes > maxOutputBytes) throw new RangeError("output byte limit exceeded");
    }
  };
  for (const owner of owners) {
    const label = owner.attributes.xlabel;
    if (!label || owner.attributes.style?.includes("invis")) continue;
    const html = isHtmlId(owner.attributes, "xlabel", label);
    count(owner.attributes.fontname ?? "Times,serif");
    count(owner.attributes.fontcolor ?? "black");
    const href = owner.attributes.href ?? owner.attributes.URL ?? owner.attributes.url;
    if (href) {
      count(href);
      count(owner.attributes.target ?? "");
      count(owner.attributes.tooltip ?? "");
    }
    for (let i = 0; i < label.length; i++) {
      if (!html && label[i] === "\\" && i + 1 < label.length) {
        const c = label[++i]!;
        if (c === "N") count("id" in owner ? owner.id : "");
        else if (c === "n" || c === "l" || c === "r") {
          if (i + 1 < label.length) {
            count(owner.attributes.fontname ?? "Times,serif");
            count(owner.attributes.fontcolor ?? "black");
          }
          // Each rendered line has at least this many bytes of SVG markup.
          bytes += 200;
        } else count("\\" + c);
      } else if (!html && label[i] === "\n") {
        if (i + 1 < label.length) {
          count(owner.attributes.fontname ?? "Times,serif");
          count(owner.attributes.fontcolor ?? "black");
        }
        bytes += 200;
      } else {
        const code = label.codePointAt(i)!;
        count(String.fromCodePoint(code));
        if (code > 0xffff) i++;
      }
      if (bytes > maxOutputBytes) throw new RangeError("output byte limit exceeded");
    }
  }
  const labels: ExternalLabel[] = [];
  for (const owner of owners) {
    const a = owner.attributes;
    if (!a.xlabel || a.style?.includes("invis")) continue;
    const fontSize = numeric(a.fontsize, 14, 1);
    let width: number, height: number;
    if (isHtmlId(a, "xlabel", a.xlabel)) {
      ({ width, height } = htmlLabel(a.xlabel, a));
    } else {
      const lines = labelLines(a.xlabel, "id" in owner ? owner.id : "");
      width = Math.max(...lines.map((line) => textWidth(line, fontSize, a.fontname)), 0);
      height = finite(lines.length * fontSize * 1.2);
    }
    const anchor = "id" in owner ? owner : { ...owner.label, width: 0, height: 0 };
    const candidates = [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1]
    ].map(([x, y]) => ({
      x: finite(anchor.x + x! * ((anchor.width + width) / 2 + 6)),
      y: finite(anchor.y + y! * ((anchor.height + height) / 2 + 6)),
      width,
      height
    }));
    // Four candidates keep placement quadratic; crowded graphs may overlap.
    const label =
      candidates.find(
        (candidate) =>
          !occupied.some(
            (box) =>
              Math.abs(box.x - candidate.x) < (box.width + width) / 2 + 2 &&
              Math.abs(box.y - candidate.y) < (box.height + height) / 2 + 2
          )
      ) ?? candidates[0]!;
    owner.xlabel = label;
    occupied.push(label);
    labels.push(label);
  }
  return labels;
}
