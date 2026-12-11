import {
  cosNumber,
  cosString,
  dictGet,
  type PdfContentNode,
  type PdfCosDict,
  type PdfCosNumber,
  type PdfCosString,
  type PdfRgbColor,
  type PdfTextCommand,
} from "../ast.js";
import { evaluateContentStreamSteps, evaluateContentStreamToDisplayList } from "../content/evaluator.js";
import type { ParsedCosDocument } from "../cos/parser.js";
import { encodeWinAnsiBytes } from "../fonts/standard14.js";

export interface RedactOptions {
  readonly fillColor?: PdfRgbColor | undefined;
  readonly replacementText?: string | undefined;
  readonly fontName?: string | undefined;
}

function boxesIntersect(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number]
): boolean {
  const ax0 = Math.min(a[0], a[2]);
  const ay0 = Math.min(a[1], a[3]);
  const ax1 = Math.max(a[0], a[2]);
  const ay1 = Math.max(a[1], a[3]);
  const bx0 = Math.min(b[0], b[2]);
  const by0 = Math.min(b[1], b[3]);
  const bx1 = Math.max(b[0], b[2]);
  const by1 = Math.max(b[1], b[3]);
  return ax0 < bx1 && ax1 > bx0 && ay0 < by1 && ay1 > by0;
}

type Matrix6 = readonly [number, number, number, number, number, number];

function multiplyMatrix(m1: Matrix6, m2: Matrix6): Matrix6 {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

export function redactPageContentAst(params: {
  readonly pageIndex: number;
  readonly width: number;
  readonly height: number;
  readonly nodes: readonly PdfContentNode[];
  readonly regions: readonly (readonly [number, number, number, number])[];
  readonly cosDoc?: ParsedCosDocument | undefined;
  readonly resourcesDict?: PdfCosDict | undefined;
  readonly options?: RedactOptions | undefined;
}): PdfContentNode[] {
  const { regions } = params;
  if (regions.length === 0) return [...params.nodes];

  // Evaluate in page order so inherited fonts, spacing, and transforms stay intact.
  // Only covered bytes become TJ advances; surviving bytes keep their font encoding.
  const redactedText = new Map<PdfCosString, { offset: number; items: (PdfCosString | PdfCosNumber)[] }>();
  const evaluation = evaluateContentStreamSteps({
    ...params,
    skipImages: true,
    onTextGlyph(token, offset, byteLength, bbox, displacement) {
      if (!regions.some(region => boxesIntersect(bbox, region))) return;
      let replacement = redactedText.get(token);
      if (!replacement) {
        replacement = { offset: 0, items: [] };
        redactedText.set(token, replacement);
      }
      if (offset > replacement.offset) replacement.items.push(cosString(token.bytes.slice(replacement.offset, offset)));
      const last = replacement.items.at(-1);
      if (last?.kind === "number") replacement.items[replacement.items.length - 1] = cosNumber(last.value + displacement);
      else replacement.items.push(cosNumber(displacement));
      replacement.offset = offset + byteLength;
    },
  });
  while (!evaluation.next().done) { /* Glyph spans are collected by onTextGlyph. */ }
  const replaceToken = (token: PdfCosString): (PdfCosString | PdfCosNumber)[] => {
    const replacement = redactedText.get(token);
    if (!replacement) return [token];
    return replacement.offset < token.bytes.length
      ? [...replacement.items, cosString(token.bytes.slice(replacement.offset))]
      : replacement.items;
  };

  let removals = 0;
  const affectedScopes = new Set<object>();

  const filterNodes = (nodes: readonly PdfContentNode[], initialCtm: Matrix6): PdfContentNode[] => {
    const out: PdfContentNode[] = [];
    let curCtm: Matrix6 = initialCtm;
    for (const node of nodes) {
      if (node.kind === "state-op" && node.operator === "cm" && node.operands.length === 6) {
        const nums = node.operands.map(o => (o.kind === "number" ? o.value : 0));
        curCtm = multiplyMatrix(curCtm, [
          nums[0]!,
          nums[1]!,
          nums[2]!,
          nums[3]!,
          nums[4]!,
          nums[5]!,
        ]);
        out.push(node);
        continue;
      }
      if (node.kind === "graphics-group") {
        out.push({ kind: "graphics-group", ops: filterNodes(node.ops, curCtm) });
        continue;
      }
      if (node.kind === "marked-content") {
        const before = removals;
        const filtered = { ...node, children: filterNodes(node.children, curCtm) };
        if (removals !== before) affectedScopes.add(node.scope ?? filtered);
        out.push(filtered);
        continue;
      }
      const evalNodes: PdfContentNode[] = [
        {
          kind: "state-op",
          operator: "cm",
          operands: curCtm.map(n => cosNumber(n)),
        },
        node,
      ];
      if (node.kind === "text-object") {
        const commands = node.commands.map((command): PdfTextCommand => {
          if (command.kind === "show-text" && redactedText.has(command.token)) {
            removals++;
            return { kind: "show-text-array", items: replaceToken(command.token) };
          }
          if (command.kind === "show-text-array" && command.items.some(item => item.kind === "string" && redactedText.has(item))) {
            removals++;
            return { ...command, items: command.items.flatMap(item => item.kind === "string" ? replaceToken(item) : [item]) };
          }
          return command;
        });
        out.push({ ...node, commands });
        continue;
      }
      if (node.kind === "xobject" || node.kind === "inline-image") {
        const singleDl = evaluateContentStreamToDisplayList({
          pageIndex: params.pageIndex,
          width: params.width,
          height: params.height,
          nodes: evalNodes,
          cosDoc: params.cosDoc,
          resourcesDict: params.resourcesDict,
        });
        const imgHit = singleDl.images.some(img => {
          const [a, b, c, d, e, f] = img.matrix;
          const xs = [e, a + e, c + e, a + c + e];
          const ys = [f, b + f, d + f, b + d + f];
          const bbox: [number, number, number, number] = [
            Math.min(...xs),
            Math.min(...ys),
            Math.max(...xs),
            Math.max(...ys),
          ];
          return regions.some(r => boxesIntersect(bbox, r));
        });
        const formGlyphHit = singleDl.glyphs.some(g => regions.some(r => boxesIntersect(g.bbox, r)));
        if (!imgHit && !formGlyphHit) {
          out.push(node);
        } else removals++;
        continue;
      }
      if (node.kind === "path-op") {
        const singleDl = evaluateContentStreamToDisplayList({
          pageIndex: params.pageIndex,
          width: params.width,
          height: params.height,
          nodes: evalNodes,
          cosDoc: params.cosDoc,
          resourcesDict: params.resourcesDict,
        });
        const pathHit = singleDl.paths.some(p => {
          let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
          for (const seg of p.segments) {
            if (seg.kind === "move" || seg.kind === "line" || seg.kind === "cubic") {
              minX = Math.min(minX, seg.x);
              minY = Math.min(minY, seg.y);
              maxX = Math.max(maxX, seg.x);
              maxY = Math.max(maxY, seg.y);
              if (seg.kind === "cubic") {
                // A Bezier stays within its control-point bounds, even when
                // both endpoints lie outside the redaction region.
                minX = Math.min(minX, seg.x1, seg.x2);
                minY = Math.min(minY, seg.y1, seg.y2);
                maxX = Math.max(maxX, seg.x1, seg.x2);
                maxY = Math.max(maxY, seg.y1, seg.y2);
              }
            } else if (seg.kind === "rect") {
              minX = Math.min(minX, seg.x);
              minY = Math.min(minY, seg.y);
              maxX = Math.max(maxX, seg.x + seg.width);
              maxY = Math.max(maxY, seg.y + seg.height);
            }
          }
          if (!Number.isFinite(minX)) return false;
          return regions.some(r => boxesIntersect([minX, minY, maxX, maxY], r));
        });
        if (!pathHit) out.push(node);
        else removals++;
        continue;
      }
      out.push(node);
    }
    return out;
  };

  const cleaned = filterNodes(params.nodes, [1, 0, 0, 1, 0, 0]);
  const clearReplacementText = (nodes: PdfContentNode[]): void => {
    for (const [index, node] of nodes.entries()) {
      if (node.kind === "graphics-group") clearReplacementText(node.ops);
      else if (node.kind === "marked-content") {
        clearReplacementText(node.children);
        if (!affectedScopes.has(node.scope ?? node)) continue;
        const resources = params.resourcesDict;
        const named = resources && params.cosDoc?.resolveDict(dictGet(resources, "Properties"));
        const properties = typeof node.properties === "string"
          ? named && params.cosDoc?.resolveDict(dictGet(named, node.properties))
          : node.properties;
        // Replacement text describes the whole original span; it cannot safely
        // be mapped to the remaining glyphs. Copy so other uses stay intact.
        nodes[index] = {
          ...node, actualText: undefined, storedActualText: undefined,
          properties: properties && dictGet(properties, "ActualText")
            ? { kind: "dict", entries: properties.entries.filter(entry => entry.key.decoded !== "ActualText") }
            : node.properties,
        };
      }
    }
  };
  clearReplacementText(cleaned);
  const fill = params.options?.fillColor ?? { r: 0, g: 0, b: 0 };
  const overlayOps: PdfContentNode[] = [
    {
      kind: "state-op",
      operator: "rg",
      operands: [cosNumber(fill.r), cosNumber(fill.g), cosNumber(fill.b)],
    },
  ];
  for (const r of regions) {
    const x = Math.min(r[0], r[2]);
    const y = Math.min(r[1], r[3]);
    const w = Math.abs(r[2] - r[0]);
    const h = Math.abs(r[3] - r[1]);
    overlayOps.push({
      kind: "path-op",
      segments: [{ kind: "rect", x, y, width: w, height: h }],
      paint: "f",
    });
    if (params.options?.replacementText) {
      overlayOps.push({
        kind: "state-op",
        operator: "rg",
        operands: [cosNumber(1), cosNumber(1), cosNumber(1)],
      });
      overlayOps.push({
        kind: "text-object",
        commands: [
          { kind: "font", fontName: params.options.fontName ?? "F1", size: Math.min(10, Math.max(6, h * 0.6)) },
          { kind: "matrix", matrix: [1, 0, 0, 1, x + 2, y + h * 0.25] },
          { kind: "show-text", token: cosString(encodeWinAnsiBytes(params.options.replacementText)) },
        ],
      });
      overlayOps.push({
        kind: "state-op",
        operator: "rg",
        operands: [cosNumber(fill.r), cosNumber(fill.g), cosNumber(fill.b)],
      });
    }
  }
  cleaned.push({ kind: "graphics-group", ops: overlayOps });
  return cleaned;
}
