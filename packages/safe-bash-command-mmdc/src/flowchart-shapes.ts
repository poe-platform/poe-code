import type { NodeShape, Point, SceneNode } from "./contracts.js";

// Mermaid's documented flowchart names and aliases share one rendering shape.
const shapeNames: readonly [NodeShape, ...string[]][] = [
  ["rect", "proc", "process", "rectangle"], ["rounded", "event"], ["stadium", "terminal", "pill"],
  ["subroutine", "fr-rect", "subprocess", "subproc", "framed-rectangle"],
  ["cylinder", "cyl", "db", "database"], ["circle", "circ"], ["diamond", "diam", "decision", "question"],
  ["hexagon", "hex", "prepare"], ["lean-r", "lean-right", "in-out"], ["lean-l", "lean-left", "out-in"],
  ["trap-b", "priority", "trapezoid-bottom", "trapezoid"], ["trap-t", "manual", "trapezoid-top", "inv-trapezoid"],
  ["dbl-circ", "double-circle"], ["notch-rect", "card", "notched-rectangle"],
  ["lin-rect", "lined-rectangle", "lined-process", "lin-proc", "shaded-process"],
  ["stateStart", "sm-circ", "start", "small-circle"], ["stateEnd", "fr-circ", "stop", "framed-circle"],
  ["fork", "join"], ["hourglass", "collate"], ["brace", "comment", "brace-l"], ["brace-r"], ["braces"],
  ["bolt", "com-link", "lightning-bolt"], ["doc", "document"], ["delay", "half-rounded-rectangle"],
  ["h-cyl", "das", "horizontal-cylinder"], ["lin-cyl", "disk", "lined-cylinder"],
  ["curv-trap", "curved-trapezoid", "display"], ["div-rect", "div-proc", "divided-rectangle", "divided-process"],
  ["tri", "extract", "triangle"], ["win-pane", "internal-storage", "window-pane"],
  ["f-circ", "junction", "filled-circle"], ["notch-pent", "loop-limit", "notched-pentagon"],
  ["flip-tri", "manual-file", "flipped-triangle"], ["sl-rect", "manual-input", "sloped-rectangle"],
  ["docs", "documents", "st-doc", "stacked-document"], ["st-rect", "procs", "processes", "stacked-rectangle"],
  ["bow-rect", "stored-data", "bow-tie-rectangle"], ["cross-circ", "summary", "crossed-circle"],
  ["tag-doc", "tagged-document"], ["tag-rect", "tagged-rectangle", "tag-proc", "tagged-process"],
  ["flag", "paper-tape"], ["odd"], ["lin-doc", "lined-document"], ["text"]
];
export const flowchartShapeNames = new Map(shapeNames.flatMap(([shape, ...aliases]) => [shape, ...aliases].map(name => [name, shape] as const)));

export interface ShapeContour {
  readonly points: readonly Point[];
  readonly closed: boolean;
  readonly filled: boolean;
}

// The same bounded contours are used for SVG, raster output, and edge attachment.
export function flowchartContours(node: Pick<SceneNode, "shape" | "x" | "y" | "width" | "height">): readonly ShapeContour[] | undefined {
  const { shape, x, y, width: w, height: h } = node;
  const contours: ShapeContour[] = [];
  const add = (points: readonly (readonly [number, number])[], closed = true, filled = closed): void => {
    contours.push({ points: points.map(([px, py]) => ({ x: x + px * w, y: y + py * h })), closed, filled });
  };
  const rect = (): void => add([[0, 0], [1, 0], [1, 1], [0, 1]]);
  const ellipse = (cx: number, cy: number, rx: number, ry: number, filled = false): void => {
    add(Array.from({ length: 48 }, (_, i) => [cx + rx * Math.cos(i * Math.PI / 24), cy + ry * Math.sin(i * Math.PI / 24)] as const), true, filled);
  };
  const wave = (top: number, reverse = false): [number, number][] => Array.from({ length: 25 }, (_, i) => {
    const px = reverse ? 1 - i / 24 : i / 24;
    return [px, top + 0.08 * Math.sin(px * Math.PI * 2)];
  });
  const doc = (): void => add([[0, 0], [1, 0], ...wave(0.9, true)]);
  switch (shape) {
    case "lean-r": add([[0.18, 0], [1, 0], [0.82, 1], [0, 1]]); break;
    case "lean-l": add([[0, 0], [0.82, 0], [1, 1], [0.18, 1]]); break;
    case "trap-b": add([[0.18, 0], [0.82, 0], [1, 1], [0, 1]]); break;
    case "trap-t": add([[0, 0], [1, 0], [0.82, 1], [0.18, 1]]); break;
    case "odd": add([[0, 0], [1, 0], [1, 1], [0, 1], [0.18, 0.5]]); break;
    case "notch-rect": add([[0.15, 0], [1, 0], [1, 1], [0, 1], [0, 0.25]]); break;
    case "hourglass": add([[0, 0], [1, 0], [0, 1], [1, 1]]); break;
    case "bolt": add([[0.6, 0], [0, 0.6], [0.45, 0.6], [0.4, 1], [1, 0.4], [0.55, 0.4]]); break;
    case "tri": add([[0.5, 0], [1, 1], [0, 1]]); break;
    case "flip-tri": add([[0, 0], [1, 0], [0.5, 1]]); break;
    case "notch-pent": add([[0.2, 0], [0.8, 0], [1, 0.3], [1, 1], [0, 1], [0, 0.3]]); break;
    case "sl-rect": add([[0, 0.25], [1, 0], [1, 1], [0, 1]]); break;
    case "delay":
    case "curv-trap": {
      const arc = Array.from({ length: 25 }, (_, i) => [0.75 + 0.25 * Math.cos(-Math.PI / 2 + i * Math.PI / 24), 0.5 + 0.5 * Math.sin(-Math.PI / 2 + i * Math.PI / 24)] as const);
      add([[shape === "delay" ? 0 : 0.18, 0], ...arc, [shape === "delay" ? 0 : 0.18, 1], [0, 0.5]]);
      break;
    }
    case "doc": doc(); break;
    case "flag": add([...wave(0.1), ...wave(0.9, true)]); break;
    case "lin-doc": doc(); add([[0.12, 0], [0.12, 0.94]], false); break;
    case "tag-doc": doc(); add([[0.8, 0], [0.8, 0.25], [1, 0.25]], false); break;
    case "lin-rect": rect(); add([[0.12, 0], [0.12, 1]], false); break;
    case "div-rect": rect(); add([[0, 0.25], [1, 0.25]], false); break;
    case "win-pane": rect(); add([[0, 0.2], [1, 0.2]], false); add([[0.12, 0], [0.12, 1]], false); break;
    case "tag-rect": rect(); add([[0.8, 0], [0.8, 0.25], [1, 0.25]], false); break;
    case "st-rect":
    case "docs":
      for (const offset of [0.12, 0.06, 0]) {
        const bottom = shape === "docs" ? wave(0.8, true).map(([px, py]) => [px * 0.88 + offset, py - offset + 0.12] as const) : [[0.88 + offset, 1 - offset], [offset, 1 - offset]] as const;
        add([[offset, 0.12 - offset], [0.88 + offset, 0.12 - offset], ...bottom]);
      }
      break;
    case "dbl-circ": ellipse(0.5, 0.5, 0.5, 0.5, true); ellipse(0.5, 0.5, 0.42, 0.42); break;
    case "cross-circ": ellipse(0.5, 0.5, 0.5, 0.5, true); add([[0.1464, 0.1464], [0.8536, 0.8536]], false); add([[0.1464, 0.8536], [0.8536, 0.1464]], false); break;
    case "f-circ": ellipse(0.5, 0.5, 0.5, 0.5, true); break;
    case "fork": rect(); break;
    case "h-cyl": {
      const arc = (cx: number, start: number): (readonly [number, number])[] => Array.from({ length: 25 }, (_, i) => [cx + 0.12 * Math.cos(start + i * Math.PI / 24), 0.5 + 0.5 * Math.sin(start + i * Math.PI / 24)] as const);
      add([...arc(0.12, Math.PI / 2), ...arc(0.88, -Math.PI / 2)]);
      ellipse(0.88, 0.5, 0.12, 0.5); break;
    }
    case "lin-cyl": {
      const arc = (cy: number, start: number): (readonly [number, number])[] => Array.from({ length: 25 }, (_, i) => [0.5 + 0.5 * Math.cos(start + i * Math.PI / 24), cy + 0.12 * Math.sin(start + i * Math.PI / 24)] as const);
      add([...arc(0.12, Math.PI), ...arc(0.88, 0)]);
      ellipse(0.5, 0.12, 0.5, 0.12); add(arc(0.22, 0), false); add(arc(0.32, 0), false); break;
    }
    case "bow-rect": {
      const side = (right: boolean): (readonly [number, number])[] => Array.from({ length: 25 }, (_, i) => {
        const py = right ? i / 24 : 1 - i / 24;
        return [(right ? 1 : 0) - (right ? 1 : -1) * 0.15 * Math.sin(py * Math.PI), py];
      });
      add([...side(false), ...side(true)]); break;
    }
    case "brace": case "brace-r": case "braces":
      if (shape !== "brace-r") add([[0.12, 0], [0.06, 0.05], [0.06, 0.4], [0, 0.5], [0.06, 0.6], [0.06, 0.95], [0.12, 1]], false);
      if (shape !== "brace") add([[0.88, 0], [0.94, 0.05], [0.94, 0.4], [1, 0.5], [0.94, 0.6], [0.94, 0.95], [0.88, 1]], false);
      break;
    case "text": break;
    default: return undefined;
  }
  return contours;
}
