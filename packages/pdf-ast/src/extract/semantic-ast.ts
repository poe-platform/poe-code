import type { PdfDisplayList, PdfExtractedPage, PdfExtractedTable, PdfLinkAnnotation, PdfSemanticLink, PdfSemanticNode, PdfTextBlock } from "../ast.js";

function parseOrderedListPrefix(text: string): { start: number; body: string } | undefined {
  let pos = 0;
  while (pos < text.length) {
    const c = text.charCodeAt(pos);
    if (c >= 0x30 && c <= 0x39) {
      pos++;
    } else {
      break;
    }
  }
  if (pos === 0 || pos >= text.length) return undefined;
  const sep = text[pos];
  if ((sep === "." || sep === ")") && text[pos + 1] === " ") {
    const start = Number(text.slice(0, pos));
    if (Number.isSafeInteger(start)) return { start, body: text.slice(pos + 2).trimStart() };
  }
  return undefined;
}

function blockLinks(block: PdfTextBlock, annotations: readonly PdfLinkAnnotation[]): PdfSemanticLink[] {
  if (!annotations.some(annotation => annotation.uri)) return [];
  const links: { start: number; end: number; uri: string }[] = [];
  const text = block.lines.map(line => line.text).join(" ");
  let offset = text.trimStart().length - text.length;
  let previous: PdfLinkAnnotation | undefined;
  for (const line of block.lines) {
    for (const word of line.words) {
      for (const glyph of word.glyphs) {
        const x = (glyph.bbox[0] + glyph.bbox[2]) / 2;
        const y = (glyph.bbox[1] + glyph.bbox[3]) / 2;
        const annotation = annotations.find(link => link.uri
          && x >= Math.min(link.rect[0], link.rect[2]) && x <= Math.max(link.rect[0], link.rect[2])
          && y >= Math.min(link.rect[1], link.rect[3]) && y <= Math.max(link.rect[1], link.rect[3]));
        const end = offset + glyph.unicode.length;
        if (annotation?.uri && glyph.unicode.length > 0) {
          const last = links.at(-1);
          if (last && previous === annotation) last.end = end;
          else links.push({ start: offset, end, uri: annotation.uri });
        }
        previous = annotation;
        offset = end;
      }
      offset++; // Spaces inserted between extracted words and lines.
    }
  }
  return links;
}

export function buildSemanticAstFromPages(
  pages: readonly PdfExtractedPage[],
  tablesByPage: ReadonlyMap<number, readonly PdfExtractedTable[]>,
  displayLists: readonly PdfDisplayList[]
): PdfSemanticNode[] {
  const nodes: PdfSemanticNode[] = [];

  for (const page of pages) {
    const pageTables = tablesByPage.get(page.pageIndex) ?? [];
    const dl = displayLists.find(d => d.pageIndex === page.pageIndex);

    const images = (dl?.images ?? []).map((image, imageIndex) => {
      const [a, b, c, d, e, f] = image.matrix;
      return {
        kind: "image" as const,
        pageIndex: page.pageIndex,
        imageIndex,
        bbox: [
          Math.min(e, e + a, e + c, e + a + c),
          Math.min(f, f + b, f + d, f + b + d),
          Math.max(e, e + a, e + c, e + a + c),
          Math.max(f, f + b, f + d, f + b + d),
        ] as const,
        width: image.width,
        height: image.height,
      };
    });
    const positioned: { bbox: PdfTextBlock["bbox"]; node: PdfSemanticNode }[] = [
      ...images.map(image => ({ bbox: image.bbox, node: image })),
      ...pageTables.map(table => ({
        bbox: table.bbox,
        node: { kind: "table" as const, headers: table.headers, rows: table.rows },
      })),
    ];
    positioned.sort((a, b) => b.bbox[3] - a.bbox[3] || a.bbox[0] - b.bbox[0]);
    let nextPositioned = 0;

    for (const block of page.blocks) {
      // Merge tables and pictures without re-sorting columns or rotated text.
      while (nextPositioned < positioned.length && positioned[nextPositioned]!.bbox[3] >= block.bbox[3]) {
        nodes.push(positioned[nextPositioned++]!.node);
      }
      // Skip blocks that fall inside an extracted table's bounding box
      const inTable = pageTables.some(
        t =>
          block.bbox[0] >= t.bbox[0] - 8 &&
          block.bbox[2] <= t.bbox[2] + 8 &&
          block.bbox[1] >= t.bbox[1] - 8 &&
          block.bbox[3] <= t.bbox[3] + 8
      );
      if (inTable) continue;

      const text = block.lines.map(l => l.text).join(" ").trim();
      if (!text) continue;

      if (block.kind === "heading") {
        const fontSize = block.lines[0]?.words[0]?.glyphs[0]?.fontSize ?? 16;
        const level: 1 | 2 | 3 | 4 | 5 | 6 = fontSize >= 22 ? 1 : fontSize >= 18 ? 2 : 3;
        const links = blockLinks(block, dl?.annotations ?? []);
        nodes.push({ kind: "heading", level, text, ...(links.length ? { links } : {}) });
      } else if (block.kind === "list-item" || parseOrderedListPrefix(text) !== undefined) {
        for (const line of block.lines) {
          const lineText = line.text.trim();
          if (!lineText) continue;
          const orderedBody = parseOrderedListPrefix(lineText);
          const isBullet =
            lineText.startsWith("•") || lineText.startsWith("-") || lineText.startsWith("*");
          const last = nodes[nodes.length - 1];
          if (orderedBody !== undefined) {
            if (last?.kind === "list" && last.ordered &&
                (last.start ?? 1) + last.items.length === orderedBody.start) {
              last.items.push(orderedBody.body);
            } else {
              nodes.push({ kind: "list", ordered: true, start: orderedBody.start, items: [orderedBody.body] });
            }
          } else if (isBullet) {
            const cleaned = lineText.slice(1).trimStart();
            if (last?.kind === "list" && !last.ordered) {
              last.items.push(cleaned);
            } else {
              nodes.push({ kind: "list", ordered: false, items: [cleaned] });
            }
          } else if (last?.kind === "list" && last.items.length > 0) {
            last.items[last.items.length - 1] += ` ${lineText}`;
          } else {
            nodes.push({ kind: "list", ordered: false, items: [lineText] });
          }
        }
      } else {
        const links = blockLinks(block, dl?.annotations ?? []);
        nodes.push({ kind: "paragraph", text, ...(links.length ? { links } : {}) });
      }
    }

    while (nextPositioned < positioned.length) nodes.push(positioned[nextPositioned++]!.node);
  }

  return nodes;
}
