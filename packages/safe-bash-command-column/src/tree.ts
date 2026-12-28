import type { Cell } from "./display.js";
import type { ColumnBudget } from "./internal.js";

export interface Tree {
  roots: number[];
  children: number[][];
}

export async function buildTree(rows: readonly Cell[][], idColumn: number, parentColumn: number, budget: ColumnBudget): Promise<Tree> {
  // Input admission already bounds rows, fields and cells. Charge the additional
  // ID index, child lists, union forest and traversal stack before allocating them.
  for (let index = 0; index < rows.length; index++) {
    { const s = budget.step(); if (s) await s; }
    budget.retain(16);
  }
  const ids = new Map<string, number>();
  const candidates = new Map<string, number[]>();
  const children: number[][] = Array.from({ length: rows.length }, () => []);
  const parents = Array<number>(rows.length).fill(-1);
  const groups = Array.from({ length: rows.length }, (_, index) => index);
  const sizes = Array<number>(rows.length).fill(1);
  for (let index = 0; index < rows.length; index++) {
    const id = rows[index]![idColumn]?.text, parent = rows[index]![parentColumn]?.text;
    { const w = budget.work(1 + (id?.length ?? 0) + (parent?.length ?? 0)); if (w) await w; }
    // Ambiguous duplicate IDs use their first occurrence.
    if (id !== undefined && !ids.has(id)) ids.set(id, index);
    if (parent !== undefined) {
      const list = candidates.get(parent);
      if (list) list.push(index);
      else candidates.set(parent, [index]);
    }
  }
  const root = async (index: number): Promise<number> => {
    while (groups[index] !== index) {
      { const s = budget.step(); if (s) await s; }
      index = groups[index]!;
    }
    return index;
  };
  // Match upstream's parent order. Union by size skips the edge that would
  // close a cycle without walking the ancestry of every node in a deep tree.
  for (const [id, parent] of ids) {
    { const w = budget.work(1 + id.length); if (w) await w; }
    for (const child of candidates.get(id) ?? []) {
      { const s = budget.step(); if (s) await s; }
      let first = await root(parent), second = await root(child);
      if (first === second) continue;
      if (sizes[first]! < sizes[second]!) [first, second] = [second, first];
      groups[second] = first;
      sizes[first]! += sizes[second]!;
      parents[child] = parent;
      children[parent]!.push(child);
    }
  }
  const roots: number[] = [];
  for (let index = 0; index < rows.length; index++) {
    { const s = budget.step(); if (s) await s; }
    if (parents[index] === -1) roots.push(index);
  }
  return { roots, children };
}

export async function treeRows(rows: readonly Cell[][], tree: Tree, treeColumn: number, visible: boolean, budget: ColumnBudget, remainingCells: number): Promise<Cell[][]> {
  const result: Cell[][] = [], branches: string[] = [];
  const stack: { index: number; depth: number; last: boolean }[] = [];
  for (let index = tree.roots.length - 1; index >= 0; index--) {
    { const s = budget.step(); if (s) await s; }
    stack.push({ index: tree.roots[index]!, depth: 0, last: true });
  }
  let addedCells = 0;
  while (stack.length) {
    { const s = budget.step(); if (s) await s; }
    const { index, depth, last } = stack.pop()!;
    const row = rows[index]!;
    branches.length = Math.max(0, depth - 1);
    if (depth && visible) {
      const entry = row[treeColumn];
      if (!entry) budget.check(++addedCells, remainingCells, "cells");
      const length = depth * 2 + (entry?.text.length ?? 0);
      budget.check(depth * 2 + (entry?.width ?? 0), budget.columnLimits.maxWidth, "display width");
      { const w = budget.work(length); if (w) await w; }
      budget.retain(length);
      row[treeColumn] = {
        text: branches.join("") + (last ? "`-" : "|-") + (entry?.text ?? ""),
        width: depth * 2 + (entry?.width ?? 0),
      };
    }
    if (depth) branches.push(last ? "  " : "| ");
    result.push(row);
    const descendants = tree.children[index]!;
    for (let child = descendants.length - 1; child >= 0; child--) {
      { const s = budget.step(); if (s) await s; }
      stack.push({ index: descendants[child]!, depth: depth + 1, last: child === descendants.length - 1 });
    }
  }
  return result;
}
