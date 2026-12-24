import type { SqlValue } from "./btree.js";
import type { SqlSteps } from "./execution.js";

type Cell = { id: bigint; coordinates: number[] };
export type RtreeShadow = { suffix: string; columns: string; rows: { rowid: number | bigint; values: SqlValue[] }[] };

// SQLite's RTree stores outward-rounded binary32 bounds, not binary64 SQL REALs.
export function rtreeCoordinate(value: number, lower: boolean): number {
  let rounded = Math.fround(value);
  if (lower ? rounded > value : rounded < value) {
    const away = lower ? value < 0 : value > 0;
    rounded = Math.fround(value * (away ? 1 + 1 / 8388608 : 1 - 1 / 8388608));
  }
  return rounded;
}

export function* rtreeShadows(rows: Iterable<SqlValue[]>, dimensions: number): SqlSteps<RtreeShadow[]> {
  const node: RtreeShadow = { suffix: "node", columns: "nodeno INTEGER PRIMARY KEY,data", rows: [] };
  const rowid: RtreeShadow = { suffix: "rowid", columns: "rowid INTEGER PRIMARY KEY,nodeno", rows: [] };
  const parent: RtreeShadow = { suffix: "parent", columns: "nodeno INTEGER PRIMARY KEY,parentnode", rows: [] };
  const cellSize = 8 + dimensions * 8;
  const nodeSize = 4 + 51 * cellSize;
  let cells: Cell[] = [];
  for (const row of rows) {
    yield;
    cells.push({ id: BigInt(row[0] as number | bigint), coordinates: row.slice(1).map(Number) });
  }
  let depth = 0, nextId = 2;
  while (true) {
    const root = cells.length <= 51;
    const groups = Math.max(1, Math.ceil(cells.length / 51));
    const groupSize = Math.ceil(cells.length / groups);
    const upper: Cell[] = [];
    for (let group = 0; group < groups; group++) {
      yield;
      const children = cells.slice(group * groupSize, (group + 1) * groupSize);
      const id = root ? 1 : nextId++;
      const bytes = new Uint8Array(nodeSize);
      const view = new DataView(bytes.buffer);
      view.setUint16(0, root ? depth : 0);
      view.setUint16(2, children.length);
      const bounds = Array.from({ length: dimensions * 2 }, (_, i) => i % 2 ? -Infinity : Infinity);
      for (let i = 0; i < children.length; i++) {
        yield;
        const child = children[i]!;
        const offset = 4 + i * cellSize;
        view.setBigInt64(offset, child.id);
        for (let c = 0; c < bounds.length; c++) {
          const value = child.coordinates[c]!;
          view.setFloat32(offset + 8 + c * 4, value);
          bounds[c] = c % 2 ? Math.max(bounds[c]!, value) : Math.min(bounds[c]!, value);
        }
        (depth ? parent : rowid).rows.push({ rowid: child.id, values: [null, id] });
      }
      node.rows.push({ rowid: id, values: [null, bytes] });
      upper.push({ id: BigInt(id), coordinates: bounds });
    }
    if (root) return [node, rowid, parent];
    cells = upper;
    depth++;
  }
}

export function* readRtreeNodes(nodes: Map<bigint, Uint8Array>, dimensions: number, maxRows: number): SqlSteps<SqlValue[][]> {
  const root = nodes.get(1n);
  if (!root || root.length < 4) throw new Error("malformed RTree node");
  const depth = new DataView(root.buffer, root.byteOffset, root.byteLength).getUint16(0);
  if (depth > 40) throw new Error("malformed RTree depth");
  const pending = [{ id: 1n, depth }];
  const visited = new Set<bigint>();
  const rows: SqlValue[][] = [];
  while (pending.length) {
    yield;
    const current = pending.pop()!;
    const bytes = nodes.get(current.id);
    if (!bytes || bytes.length < 4 || visited.has(current.id)) throw new Error("malformed RTree node");
    visited.add(current.id);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = view.getUint16(2), cellSize = 8 + dimensions * 8;
    if (4 + count * cellSize > bytes.length) throw new Error("malformed RTree node");
    for (let i = 0; i < count; i++) {
      yield;
      const offset = 4 + i * cellSize, id = view.getBigInt64(offset);
      if (current.depth) {
        pending.push({ id, depth: current.depth - 1 });
        if (pending.length > nodes.size) throw new Error("malformed RTree node");
      } else {
        if (rows.length >= maxRows) throw new RangeError("maxRows limit exceeded");
        rows.push([id >= Number.MIN_SAFE_INTEGER && id <= Number.MAX_SAFE_INTEGER ? Number(id) : id,
          ...Array.from({ length: dimensions * 2 }, (_, c) => new Number(view.getFloat32(offset + 8 + c * 4)))]);
      }
    }
  }
  return rows;
}
