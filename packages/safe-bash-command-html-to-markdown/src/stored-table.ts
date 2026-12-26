import type { Budget } from "./budget.js";
import { storedInteger } from "./stored-integer.js";
import type { StoredTree } from "./stored-tree.js";

/** Flatten merged cells into occupied slots; columns and active row spans spill
 * with the rest of the document. Only the top-left slot carries cell content. */
export async function storedTable(tree: StoredTree, budget: Budget, id: number): Promise<{ rows: number; columns: number }> {
  const rows = await tree.create("root"), columns = await tree.create("root"), blank = await tree.create("td");
  let group = 0;
  const span = async (root: number, maximum: number, zero: boolean): Promise<number> => {
    const integer = await storedInteger(tree.text, root, budget);
    if (!integer || await tree.text.at(integer, 0) === "-") return 1;
    let value = 0;
    for await (const character of tree.text.characters(integer)) {
      budget.work(1); const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
      value = Math.min(maximum, value * 10 + Number(character));
    }
    return value || (zero ? 0 : 1);
  };
  for await (const row of tree.walk(id, node => node.tag !== "tr" && node.tag !== "text" && node.tag !== "table")) {
    budget.work(1); const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
    if (row.tag === "text") { await tree.append(rows, row.id); continue; }
    if (row.tag !== "tr") continue;
    let owner = row.parent;
    while (owner && owner !== id && !["thead", "tbody", "tfoot"].includes((await tree.read(owner)).tag)) {
      budget.work(1); owner = (await tree.read(owner)).parent;
    }
    if (owner !== group) {
      for await (const column of tree.children(columns)) { budget.work(1); await tree.patch(column, { rowspan: 0 }); }
      group = owner;
    }
    const expanded = await tree.create("tr");
    let cursor = (await tree.read(columns)).first;
    const slot = async (cell: number, rowspan?: number, align = 0): Promise<void> => {
      budget.add("cells"); budget.work(1);
      const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint;
      if (!cursor) {
        await tree.append(columns, await tree.create("td"));
        cursor = (await tree.read(columns)).last;
      }
      const entry = await tree.entry(cursor), column = await tree.read(entry.child);
      const remaining = rowspan ?? (column.rowspan < 0 ? -1 : Math.max(0, column.rowspan - 1));
      if (remaining !== column.rowspan) await tree.patch(column.id, { rowspan: remaining });
      if (!column.align && align) await tree.patch(column.id, { align });
      await tree.append(expanded, cell);
      cursor = entry.next;
    };
    for await (const child of tree.children(row.id)) {
      const cell = await tree.read(child);
      if (cell.tag !== "td" && cell.tag !== "th") { await tree.append(expanded, child); continue; }
      while (cursor && (await tree.read((await tree.entry(cursor)).child)).rowspan) await slot(blank);
      const width = await span(cell.colspan, 1000, false), height = await span(cell.rowspan, 65534, true);
      for (let index = 0; index < width; index++) await slot(index ? blank : child, height ? height - 1 : -1, cell.align);
    }
    while (cursor) await slot(blank);
    await tree.append(rows, expanded);
  }
  return { rows, columns };
}
