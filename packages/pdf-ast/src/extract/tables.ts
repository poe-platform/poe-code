import type { PdfDisplayList, PdfExtractedTable, PdfPlacedGlyph } from "../ast.js";

interface VerticalRule {
  readonly x: number;
  readonly yMin: number;
  readonly yMax: number;
}

function bounds(items: Iterable<{ readonly bbox: readonly number[] }>): [number, number, number, number] {
  const result: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { bbox } of items) {
    result[0] = Math.min(result[0], bbox[0]!); result[1] = Math.min(result[1], bbox[1]!);
    result[2] = Math.max(result[2], bbox[2]!); result[3] = Math.max(result[3], bbox[3]!);
  }
  return result;
}

function collectVerticalRules(displayList: PdfDisplayList): VerticalRule[] {
  const rules: VerticalRule[] = [];
  for (const path of displayList.paths) {
    if (!path.strokeColor && !path.fillColor) continue;
    let curX = 0;
    let curY = 0;
    let startX = 0;
    let startY = 0;
    for (const seg of path.segments) {
      if (seg.kind === "move") {
        curX = seg.x;
        curY = seg.y;
        startX = seg.x;
        startY = seg.y;
      } else if (seg.kind === "line") {
        if (Math.abs(seg.x - curX) <= 3 && Math.abs(seg.y - curY) >= 10) {
          rules.push({
            x: (curX + seg.x) / 2,
            yMin: Math.min(curY, seg.y),
            yMax: Math.max(curY, seg.y),
          });
        }
        curX = seg.x;
        curY = seg.y;
      } else if (seg.kind === "close") {
        if (Math.abs(startX - curX) <= 3 && Math.abs(startY - curY) >= 10) {
          rules.push({
            x: (curX + startX) / 2,
            yMin: Math.min(curY, startY),
            yMax: Math.max(curY, startY),
          });
        }
        curX = startX;
        curY = startY;
      } else if (seg.kind === "rect") {
        const yMin = Math.min(seg.y, seg.y + seg.height);
        const yMax = Math.max(seg.y, seg.y + seg.height);
        if (yMax - yMin >= 10) {
          if (Math.abs(seg.width) <= 3) {
            // Thin filled vertical rule
            rules.push({ x: seg.x + seg.width / 2, yMin, yMax });
          } else {
            // Stroked cell box left & right edges
            rules.push({ x: seg.x, yMin, yMax });
            rules.push({ x: seg.x + seg.width, yMin, yMax });
          }
        }
      }
    }
  }
  return rules;
}

export function extractTablesFromDisplayList(displayList: PdfDisplayList): PdfExtractedTable[] {
  const glyphs = displayList.glyphs.filter(g => g.unicode.trim().length > 0);
  if (glyphs.length === 0) return [];
  const verticalRules = collectVerticalRules(displayList);

  // Group glyphs by baseline row
  const sorted = [...glyphs].sort((a, b) => {
    const dy = b.baselineY - a.baselineY;
    if (Math.abs(dy) > 4) return dy;
    return a.bbox[0] - b.bbox[0];
  });

  const rowGroups: PdfPlacedGlyph[][] = [];
  for (const g of sorted) {
    const last = rowGroups[rowGroups.length - 1];
    if (last && Math.abs(last[0]!.baselineY - g.baselineY) <= 4) {
      last.push(g);
    } else {
      rowGroups.push([g]);
    }
  }

  // Split each row into cell clusters separated by horizontal gaps (> 16pt)
  const segmentedRows: Array<{
    baselineY: number;
    bbox: [number, number, number, number];
    cells: Array<{ text: string; x0: number; x1: number }>;
  }> = [];

  for (const rGroup of rowGroups) {
    rGroup.sort((a, b) => a.bbox[0] - b.bbox[0]);
    const cells: Array<{ text: string; x0: number; x1: number }> = [];
    let curCell: PdfPlacedGlyph[] = [];
    const flushCell = () => {
      if (curCell.length === 0) return;
      let text = "";
      for (let i = 0; i < curCell.length; i++) {
        if (i > 0) {
          const gap = curCell[i]!.bbox[0] - curCell[i - 1]!.bbox[2];
          if (gap > curCell[i]!.fontSize * 0.22 && !text.endsWith(" ")) {
            text += " ";
          }
        }
        text += curCell[i]!.unicode;
      }
      cells.push({
        text: text.trim(),
        x0: curCell[0]!.bbox[0],
        x1: curCell[curCell.length - 1]!.bbox[2],
      });
      curCell = [];
    };

    for (const g of rGroup) {
      if (curCell.length > 0) {
        const prev = curCell[curCell.length - 1]!;
        const crossedVerticalRule = verticalRules.some(
          r =>
            r.x >= prev.bbox[2] - 2 &&
            r.x <= g.bbox[0] + 2 &&
            r.yMin - 4 <= g.baselineY &&
            g.baselineY <= r.yMax + 4
        );
        if (g.bbox[0] - prev.bbox[2] > 16 || crossedVerticalRule) {
          flushCell();
        }
      }
      curCell.push(g);
    }
    flushCell();

    segmentedRows.push({
      baselineY: rGroup[0]!.baselineY,
      bbox: bounds(rGroup),
      cells,
    });
  }

  if (segmentedRows.length < 2) return [];

  // Multi-cell rows establish columns; aligned sparse rows can continue a table.
  const tables: PdfExtractedTable[] = [];
  let currentCluster: typeof segmentedRows = [];
  let colAnchors: number[] = [];
  let lastMultiCellRow = -1;

  const matchesAnchor = (anchor: number, x: number, baselineY: number) =>
    Math.abs(anchor - x) <= 24 && !verticalRules.some(r =>
      r.x > Math.min(anchor, x) + 1 && r.x < Math.max(anchor, x) - 1 &&
      r.yMin - 4 <= baselineY && baselineY <= r.yMax + 4
    );

  const flushCluster = () => {
    if (lastMultiCellRow < 0) return;
    // Without a following multi-cell row, require a shared column rule. This
    // keeps aligned prose below a whitespace table out of its bounding box.
    let end = lastMultiCellRow + 1;
    while (end < currentCluster.length && verticalRules.some(r =>
      r.x > colAnchors[0]! && r.x < colAnchors[colAnchors.length - 1]! &&
      r.yMax + 4 >= currentCluster[lastMultiCellRow]!.baselineY &&
      r.yMin - 4 <= currentCluster[end]!.baselineY
    )) {
      end++;
    }
    const tableRows = currentCluster.slice(0, end);
    if (tableRows.length < 2 || colAnchors.length < 2) return;

    const matrix: string[][] = tableRows.map(row => {
      const outRow = new Array<string>(colAnchors.length).fill("");
      for (const cell of row.cells) {
        let bestIdx = 0;
        let bestDist = Infinity;
        for (let i = 0; i < colAnchors.length; i++) {
          if (!matchesAnchor(colAnchors[i]!, cell.x0, row.baselineY)) continue;
          const dist = Math.abs(colAnchors[i]! - cell.x0);
          if (dist < bestDist) {
            bestDist = dist;
            bestIdx = i;
          }
        }
        outRow[bestIdx] = outRow[bestIdx] ? `${outRow[bestIdx]} ${cell.text}` : cell.text;
      }
      return outRow;
    });

    tables.push({
      pageIndex: displayList.pageIndex,
      bbox: bounds(tableRows),
      headers: matrix[0] ?? [],
      rows: matrix.slice(1),
    });
  };

  for (const row of segmentedRows) {
    const prev = currentCluster.at(-1);
    const sparse = row.cells.length === 1;
    const cell = row.cells[0]!;
    const aligned = !sparse || colAnchors.some((anchor, i) =>
      matchesAnchor(anchor, cell.x0, row.baselineY) &&
      (i + 1 === colAnchors.length || cell.x1 < colAnchors[i + 1]!)
    );
    if (prev && (prev.baselineY - row.baselineY > 42 || !aligned)) {
      flushCluster();
      currentCluster = [];
      colAnchors = [];
      lastMultiCellRow = -1;
    }
    if (sparse && currentCluster.length === 0) continue;
    currentCluster.push(row);
    if (!sparse) {
      lastMultiCellRow = currentCluster.length - 1;
      for (const cell of row.cells) {
        if (!colAnchors.some(anchor => matchesAnchor(anchor, cell.x0, row.baselineY))) {
          colAnchors.push(cell.x0);
        }
      }
      colAnchors.sort((a, b) => a - b);
    }
  }
  flushCluster();

  return tables;
}
