import { flowchartContours } from "./flowchart-shapes.js";
import {
  cosArray, cosDict, cosHexString, cosName, cosNumber, dictSet,
  embedTrueTypeFontInCos, parseTrueTypeFont,
  type PdfContentNode, type PdfDocument, type PdfPathSegment, type PdfTextCommand
} from "@poe-code/pdf-ast";
import { getEmbeddedFontBytes, getGlyphOutline, glyphVariant } from "./font.js";
import { MermaidError, type MermaidBudget, type MermaidScene, type Point, type SceneMarker, type SceneTextLine } from "./contracts.js";
import { parseCssColor } from "./theme.js";

function state(operator: string, ...values: number[]): PdfContentNode {
  return { kind: "state-op", operator, operands: values.map(value => cosNumber(value)) };
}

function polygon(points: readonly Point[], close = true): PdfPathSegment[] {
  return [...points.map((point, index): PdfPathSegment => ({ kind: index ? "line" : "move", ...point })), ...(close ? [{ kind: "close" } as const] : [])];
}

function roundedRect(x: number, y: number, width: number, height: number, radius = 0): PdfPathSegment[] {
  const r = Math.min(radius, width / 2, height / 2), k = r * 0.5522847498;
  if (!r) return [{ kind: "rect", x, y, width, height }];
  return [
    { kind: "move", x: x + r, y }, { kind: "line", x: x + width - r, y },
    { kind: "cubic", x1: x + width - r + k, y1: y, x2: x + width, y2: y + r - k, x: x + width, y: y + r },
    { kind: "line", x: x + width, y: y + height - r },
    { kind: "cubic", x1: x + width, y1: y + height - r + k, x2: x + width - r + k, y2: y + height, x: x + width - r, y: y + height },
    { kind: "line", x: x + r, y: y + height },
    { kind: "cubic", x1: x + r - k, y1: y + height, x2: x, y2: y + height - r + k, x, y: y + height - r },
    { kind: "line", x, y: y + r },
    { kind: "cubic", x1: x, y1: y + r - k, x2: x + r - k, y2: y, x: x + r, y }, { kind: "close" }
  ];
}

function ellipse(cx: number, cy: number, rx: number, ry = rx): PdfPathSegment[] {
  const k = 0.5522847498;
  return [
    { kind: "move", x: cx + rx, y: cy },
    { kind: "cubic", x1: cx + rx, y1: cy + ry * k, x2: cx + rx * k, y2: cy + ry, x: cx, y: cy + ry },
    { kind: "cubic", x1: cx - rx * k, y1: cy + ry, x2: cx - rx, y2: cy + ry * k, x: cx - rx, y: cy },
    { kind: "cubic", x1: cx - rx, y1: cy - ry * k, x2: cx - rx * k, y2: cy - ry, x: cx, y: cy - ry },
    { kind: "cubic", x1: cx + rx * k, y1: cy - ry, x2: cx + rx, y2: cy - ry * k, x: cx + rx, y: cy }, { kind: "close" }
  ];
}

export function* drawPdfSceneSteps(scene: MermaidScene, document: PdfDocument, budget: MermaidBudget): Generator<void, { ops: PdfContentNode[]; resources: ReturnType<typeof cosDict> }, void> {
  const ops: PdfContentNode[] = [];
  const fonts = new Map<string, { font: ReturnType<typeof parseTrueTypeFont>; glyphs: Map<number, string> }>();
  const resources = cosDict();
  const alphaStates = new Map<string, string>();
  const fontResources = cosDict(), alphaResources = cosDict();
  dictSet(resources, "Font", fontResources);
  dictSet(resources, "ExtGState", alphaResources);

  function colors(fill: string | undefined, stroke: string | undefined): PdfContentNode[] {
    const f = parseCssColor(fill ?? "transparent"), s = parseCssColor(stroke ?? "transparent");
    const key = `${f.a}:${s.a}`;
    let name = alphaStates.get(key);
    if (!name) {
      name = `A${alphaStates.size}`;
      alphaStates.set(key, name);
      dictSet(alphaResources, name, cosDict({ Type: cosName("ExtGState"), ca: cosNumber(f.a / 255), CA: cosNumber(s.a / 255) }));
    }
    return [state("rg", f.r / 255, f.g / 255, f.b / 255), state("RG", s.r / 255, s.g / 255, s.b / 255), { kind: "state-op", operator: "gs", operands: [cosName(name)] }];
  }

  function path(segments: PdfPathSegment[], fill?: string, stroke?: string, width = 1, dashed = false, clip?: PdfPathSegment[]): void {
    budget.chargeWork(segments.length);
    budget.chargeMemoryBytes(256 + segments.length * 80);
    ops.push({ kind: "graphics-group", ops: [
      ...colors(fill, stroke), state("w", width), state("J", 1), state("j", 1),
      ...(dashed ? [{ kind: "state-op", operator: "d", operands: [cosArray([cosNumber(5), cosNumber(4)]), cosNumber(0)] } as PdfContentNode] : []),
      ...(clip ? [{ kind: "path-op", segments: clip, paint: "n", clip: "W" } as PdfContentNode] : []),
      { kind: "path-op", segments, paint: fill ? (stroke ? "B" : "f") : "S" }
    ] });
  }

  function shadow(outline: PdfPathSegment[]): void {
    const color = parseCssColor(scene.theme.shadowColor);
    for (const [offset, alpha] of [[3, 0.08], [2, 0.12], [1, 0.18]] as const) {
      const start = ops.length;
      path(outline, `rgba(${color.r},${color.g},${color.b},${color.a / 255 * alpha})`);
      ops.push({ kind: "graphics-group", ops: [state("cm", 1, 0, 0, 1, 0, offset), ...ops.splice(start)] });
    }
  }

  function line(x1: number, y1: number, x2: number, y2: number, stroke: string, width = 1, dashed = false): void {
    path(polygon([{ x: x1, y: y1 }, { x: x2, y: y2 }], false), undefined, stroke, width, dashed);
  }

  function* text(textLine: SceneTextLine): Generator<void, void, void> {
    let x = textLine.x - (textLine.align === "center" ? textLine.width / 2 : textLine.align === "right" ? textLine.width : 0);
    const commands: PdfTextCommand[] = [];
    for (const symbol of textLine.text) {
      budget.chargeWork();
      budget.chargeMemoryBytes(256);
      const cp = symbol.codePointAt(0)!;
      const glyph = getGlyphOutline(cp, textLine.fontFamily, textLine.fontWeight);
      if (!glyph) throw new MermaidError("E_UNSUPPORTED", `The embedded fonts lack glyph U+${cp.toString(16).toUpperCase().padStart(4, "0")}; use SVG output for labels requiring other fonts`);
      const variant = glyphVariant(cp, textLine.fontFamily, textLine.fontWeight);
      if (!variant) {
        // The last-resort bitmap has no TrueType glyph ID. Paint its runs directly.
        const scale = textLine.fontSize / 1000;
        if (glyph.contours.length) path(glyph.contours.map(run => ({
          kind: "rect", x: x + run[0]!.x * scale, y: textLine.y - run[0]!.y * scale,
          width: (run[1]!.x - run[0]!.x) * scale, height: (run[0]!.y - run[2]!.y) * scale
        })), textLine.color);
        x += glyph.advanceWidth * scale;
        yield;
        continue;
      }
      let entry = fonts.get(variant);
      if (!entry) {
        const bytes = getEmbeddedFontBytes(variant);
        budget.chargeMemoryBytes(bytes.byteLength * 3);
        entry = { font: parseTrueTypeFont(bytes), glyphs: new Map<number, string>() };
        fonts.set(variant, entry);
      }
      const gid = entry.font.getGlyphId(cp);
      entry.glyphs.set(gid, symbol);
      commands.push({ kind: "font", fontName: variant, size: textLine.fontSize },
        { kind: "matrix", matrix: [1, 0, 0, -1, x, textLine.y] },
        { kind: "show-text", token: cosHexString(Uint8Array.of(gid >> 8, gid & 255)) });
      x += glyph.advanceWidth * textLine.fontSize / entry.font.unitsPerEm;
      if (commands.length % 192 === 0) yield;
    }
    if (commands.length) ops.push({ kind: "graphics-group", ops: [...colors(textLine.color, undefined), { kind: "text-object", commands }] });
  }

  function marker(mark: SceneMarker | undefined): void {
    if (!mark || mark.kind === "none") return;
    const start = ops.length, { stroke, fill } = mark;
    const p = (points: number[][], closed = false, color?: string) => path(polygon(points.map(([x, y]) => ({ x: x!, y: y! })), closed), color, stroke, 1.5);
    switch (mark.kind) {
      case "arrow": p([[-9, -3.5], [0, 0], [-9, 3.5], [-6.8, 0]], true, fill); break;
      case "openArrow": p([[-8, -3.5], [0, 0], [-8, 3.5]]); break;
      case "cross": p([[-9, -4], [-1, 4]]); p([[-9, 4], [-1, -4]]); break;
      case "umlHollowTriangle": p([[-10, -4], [0, 0], [-10, 4]], true, fill); break;
      case "umlComposition": case "umlAggregation": p([[-12, 0], [-6, -3.5], [0, 0], [-6, 3.5]], true, mark.kind === "umlComposition" ? stroke : fill); break;
      case "erExactlyOne": p([[-5, -4.5], [-5, 4.5]]); p([[-9, -4.5], [-9, 4.5]]); break;
      case "erZeroOrOne": p([[-4, -4.5], [-4, 4.5]]); path(ellipse(-10, 0, 3.2), fill, stroke, 1.5); break;
      case "erOneOrMore": p([[-9, -4.5], [-9, 4.5]]); p([[0, -4.5], [-9, 0], [0, 4.5]]); break;
      case "erZeroOrMore": p([[0, -4.5], [-8, 0], [0, 4.5]]); path(ellipse(-12, 0, 3.2), fill, stroke, 1.5); break;
    }
    const c = Math.cos(mark.angleRadians), s = Math.sin(mark.angleRadians);
    ops.push({ kind: "graphics-group", ops: [state("cm", c, s, -s, c, mark.tip.x, mark.tip.y), ...ops.splice(start)] });
  }

  // PDF places the diagram at the viewport's top left; paint its full canvas.
  const scale = Math.min(scene.width / scene.viewBox.width, scene.height / scene.viewBox.height);
  path(roundedRect(scene.viewBox.x, scene.viewBox.y, scene.width / scale, scene.height / scale), scene.backgroundColor);
  for (const backgrounds of [true, false]) {
    if (!backgrounds) for (const life of scene.lifelines) line(life.x, life.y1, life.x, life.y2, life.stroke, 1.25, true);
    for (const group of scene.groups) {
      yield;
      if ((group.kind === "participantBox" || group.kind === "sequenceBlock") !== backgrounds) continue;
      const outline = roundedRect(group.x, group.y, group.width, group.height, group.rx);
      path(outline, group.fill);
      path(roundedRect(group.x, group.y, group.width, group.headerHeight), group.headerFill, undefined, 1, false, outline);
      line(group.x, group.y + group.headerHeight, group.x + group.width, group.y + group.headerHeight, group.stroke);
      path(outline, undefined, group.stroke, group.strokeWidth, group.dashed);
      if (group.kind !== "sequenceBlock") yield* text(group.label);
      for (const divider of group.sectionDividers ?? []) {
        line(group.x, divider.y, group.x + group.width, divider.y, group.stroke, 1, true);
        if (divider.label) {
          path(roundedRect(divider.label.x - 6, divider.y + 3, Math.ceil(divider.label.width + 12), 17, 4), scene.theme.surface, scene.theme.border, 0.75);
          yield* text(divider.label);
        }
      }
    }
  }
  for (const act of scene.activations) path(roundedRect(act.x, act.y, act.width, act.height, 2), act.fill, act.stroke, 1.25);
  for (const group of scene.groups) {
    if (group.kind !== "sequenceBlock" || !group.headerHeight) continue;
    path(roundedRect(group.x + 1, group.y + 1, group.width - 2, group.headerHeight, Math.max(0, group.rx - 1)), group.headerFill, group.stroke);
    yield* text(group.label);
  }
  for (const edge of scene.edges) {
    yield;
    let x = 0, y = 0;
    const segments: PdfPathSegment[] = [];
    for (const segment of edge.segments) {
      if (segment.kind === "Q") segments.push({ kind: "cubic", x1: x + 2 / 3 * (segment.cx - x), y1: y + 2 / 3 * (segment.cy - y), x2: segment.x + 2 / 3 * (segment.cx - segment.x), y2: segment.y + 2 / 3 * (segment.cy - segment.y), x: segment.x, y: segment.y });
      else segments.push({ kind: segment.kind === "M" ? "move" : "line", x: segment.x, y: segment.y });
      ({ x, y } = segment);
    }
    path(segments, undefined, edge.stroke, edge.strokeWidth, edge.lineStyle === "dotted");
    marker(edge.startMarker); marker(edge.endMarker);
  }
  for (const slice of scene.slices ?? []) { yield; path(polygon(slice.points), slice.fill); }
  for (const node of scene.nodes) {
    yield;
    const { x, y, width: w, height: h, fill, stroke, strokeWidth } = node;
    const cx = x + w / 2, cy = y + h / 2;
    const contours = flowchartContours(node);
    if (contours) {
      for (const contour of contours) path(polygon(contour.points, contour.closed), contour.filled ? fill : undefined, stroke, strokeWidth);
    } else {
      let outline = roundedRect(x, y, w, h, node.rx);
      if (node.shape === "diamond") outline = polygon([{ x: cx, y }, { x: x + w, y: cy }, { x: cx, y: y + h }, { x, y: cy }]);
      else if (node.shape === "hexagon") outline = polygon([{ x: x + 12, y }, { x: x + w - 12, y }, { x: x + w, y: cy }, { x: x + w - 12, y: y + h }, { x: x + 12, y: y + h }, { x, y: cy }]);
      else if (node.shape === "circle" || node.shape === "stateStart" || node.shape === "stateEnd") outline = ellipse(cx, cy, Math.min(w, h) / 2 - (node.shape === "stateStart" ? 2 : node.shape === "stateEnd" ? 1 : 0));
      else if (node.shape === "cylinder") {
        const ry = Math.min(11, Math.max(9, Math.round(w * 0.075))), k = 0.5522847498;
        outline = [
          { kind: "move", x, y: y + ry },
          { kind: "cubic", x1: x, y1: y + ry * (1 - k), x2: cx - w / 2 * k, y2: y, x: cx, y },
          { kind: "cubic", x1: cx + w / 2 * k, y1: y, x2: x + w, y2: y + ry * (1 - k), x: x + w, y: y + ry },
          { kind: "line", x: x + w, y: y + h - ry },
          { kind: "cubic", x1: x + w, y1: y + h - ry * (1 - k), x2: cx + w / 2 * k, y2: y + h, x: cx, y: y + h },
          { kind: "cubic", x1: cx - w / 2 * k, y1: y + h, x2: x, y2: y + h - ry * (1 - k), x, y: y + h - ry }, { kind: "close" }
        ];
      }
      if (node.shadow) shadow(outline);
      path(outline, fill, stroke, strokeWidth);
      if (node.headerFill && node.headerHeight) {
        path(roundedRect(x, y, w, node.headerHeight), node.headerFill, undefined, 1, false, outline);
        path(outline, undefined, stroke, strokeWidth);
      }
      if (node.shape === "cylinder") {
        const ry = Math.min(11, Math.max(9, Math.round(w * 0.075)));
        path(ellipse(cx, y + ry, w / 2, ry), fill.toLowerCase() === "#172554" ? "#1e3a8a" : "#dbeafe", stroke, strokeWidth);
      }
      if (node.shape === "stateEnd") path(ellipse(cx, cy, Math.max(4, Math.min(w, h) / 2 - 6)), stroke);
    }
    for (const divider of node.dividers) line(divider.x1, divider.y1, divider.x2, divider.y2, divider.stroke);
    for (const badge of node.badges) {
      path(roundedRect(badge.x, badge.y, badge.width, badge.height, badge.rx), badge.fill, badge.stroke);
      yield* text(badge.text);
    }
    for (const label of node.lines) yield* text(label);
  }
  for (const edge of scene.edges) for (const pill of [edge.labelPill, edge.sourceLabelPill, edge.targetLabelPill]) {
    if (!pill) continue;
    path(roundedRect(pill.x, pill.y, pill.width, pill.height, pill.rx), pill.fill, pill.stroke);
    for (const label of pill.lines) yield* text(label);
  }
  for (const note of scene.notes) {
    yield;
    const outline = roundedRect(note.x, note.y, note.width, note.height, note.rx);
    if (note.shadow) shadow(outline);
    path(outline, note.fill, note.stroke, 1.25);
    for (const label of note.lines) yield* text(label);
  }
  for (const [name, entry] of fonts) {
    budget.check();
    dictSet(fontResources, name, embedTrueTypeFontInCos(document.cos, entry.font, entry.glyphs));
    yield;
  }
  return { ops, resources };
}
