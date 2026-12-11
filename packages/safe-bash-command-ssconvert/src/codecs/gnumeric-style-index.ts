import type {Range} from "../workbook.js";

/** A bounding-box tree over source regions; indices retain XML precedence. */
export async function createGnumericStyleIndex(regions: readonly {bounds: Range}[], tick: () => void) {
  type Node = {bounds: Range; index: number} | {bounds: Range; left: Node; right: Node};
  let work = 0;
  async function build(indices: number[]): Promise<Node | undefined> {
    if (!indices.length) return undefined;
    const bounds = {...regions[indices[0]!]!.bounds};
    for (const index of indices) {
      tick();
      if (++work % 2048 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); tick(); }
      const b = regions[index]!.bounds;
      bounds.startRow = Math.min(bounds.startRow, b.startRow); bounds.endRow = Math.max(bounds.endRow, b.endRow);
      bounds.startColumn = Math.min(bounds.startColumn, b.startColumn); bounds.endColumn = Math.max(bounds.endColumn, b.endColumn);
    }
    if (indices.length === 1) return {bounds, index: indices[0]!};
    const row = bounds.endRow - bounds.startRow >= bounds.endColumn - bounds.startColumn;
    indices.sort((a, b) => {
      tick();
      const x = regions[a]!.bounds, y = regions[b]!.bounds;
      return row ? x.startRow + x.endRow - y.startRow - y.endRow : x.startColumn + x.endColumn - y.startColumn - y.endColumn;
    });
    const middle = Math.floor(indices.length / 2);
    return {bounds, left: (await build(indices.slice(0, middle)))!, right: (await build(indices.slice(middle)))!};
  }
  const root = await build(regions.map((_, index) => index));
  return function* overlaps(bounds: Range): Generator<number> {
    const pending = root ? [root] : [];
    while (pending.length) {
      tick();
      const node = pending.pop()!, b = node.bounds;
      if (b.startRow > bounds.endRow || b.endRow < bounds.startRow || b.startColumn > bounds.endColumn || b.endColumn < bounds.startColumn) continue;
      if ("index" in node) yield node.index;
      else pending.push(node.right, node.left);
    }
  };
}
