import { InvalidValueError } from "./archive.js";
import type { DocumentBudget } from "./budget.js";
import { cellCoordinates } from "./location-index.js";
import { SelectionError } from "./location-token.js";
import { InvalidPackageError, type XmlElement } from "./package-xml.js";
import { runElementOpen } from "./run-properties.js";
import { UnsupportedEditError, type DocumentXmlEditor } from "./xml-write.js";
import { tableRows } from "./table-rows.js";
import { tableGridCount } from "./table-grid-count.js";

function children(node: XmlElement, name: string): XmlElement[] { return node.children.filter(c => c.namespace === node.namespace && c.localName === name); }
function one(node: XmlElement, name: string, projected: (node: XmlElement) => readonly XmlElement[] = node => node.children): XmlElement | undefined {
  const found = projected(node).filter(child => child.namespace === node.namespace && child.localName === name);
  if (found.length > 1) throw new InvalidPackageError("Duplicate table grid property.");
  return found[0];
}
function attribute(node: XmlElement, name: string): string | undefined { return node.attributes.find(a => a.namespace === node.namespace && a.localName === name)?.value; }
interface PhysicalCell { node: XmlElement; parent: XmlElement; row: number; column: number; span: number; owner: LogicalCell }
interface LogicalCell { node: XmlElement; row: number; column: number; rowSpan: number; columnSpan: number; physical: PhysicalCell[] }

/** Parse physical continuations separately from their owning rectangular cells. */
export function mergedTableGrid(table: XmlElement, budget: DocumentBudget, projected: (node: XmlElement) => readonly XmlElement[] = node => node.children) {
  const nativeChildren = (node: XmlElement, name: string) => projected(node).filter(child => child.namespace === node.namespace && child.localName === name);
  const oneNative = (node: XmlElement, name: string) => {
    const found = nativeChildren(node, name);
    if (found.length > 1) throw new InvalidPackageError("Duplicate table grid property.");
    return found[0];
  };
  const grid = oneNative(table, "tblGrid"), rows = tableRows(table, node => node, projected, budget);
  const columns = grid ? nativeChildren(grid, "gridCol") : [];
  if (!columns.length || !rows.length) throw new InvalidPackageError("Expected a nonempty table grid.");
  budget.table(rows.length, columns.length);
  const owners: LogicalCell[] = [], physical: PhysicalCell[][] = [], slots: (LogicalCell | undefined)[][] = [];
  let above = new Map<number, LogicalCell>();
  for (const [r, row] of rows.entries()) {
    const props = oneNative(row, "trPr");
    let cursor = tableGridCount(props && oneNative(props, "gridBefore"), 0);
    const after = tableGridCount(props && oneNative(props, "gridAfter"), 0), next = new Map<number, LogicalCell>();
    physical.push([]); slots.push([]);
    const cells: { node: XmlElement; parent: XmlElement }[] = [];
    const pending = [{ parent: row, children: projected(row), index: 0 }];
    while (pending.length) {
      const frame = pending.at(-1)!;
      if (frame.index === frame.children.length) { pending.pop(); continue; }
      const node = frame.children[frame.index++]!;
      budget.charge("work", 1);
      if (node.namespace !== table.namespace) continue;
      if (node.localName === "tc") cells.push({ node, parent: frame.parent });
      else if (node.localName === "sdt" || node.localName === "customXml") {
        const parent = node.localName === "sdt" ? oneNative(node, "sdtContent") : node;
        if (!parent) throw new UnsupportedEditError("A cell wrapper requires content.");
        pending.push({ parent, children: projected(parent), index: 0 });
      }
    }
    const groups: { cells: { node: XmlElement; parent: XmlElement; span: number }[]; column: number; span: number; merge: string | undefined }[] = [];
    let horizontal: typeof groups[number] | undefined;
    for (const { node, parent } of cells) {
      const props = oneNative(node, "tcPr"), span = tableGridCount(props && oneNative(props, "gridSpan"), 1);
      if (!span || cursor + span > columns.length) throw new InvalidPackageError("Cell exceeds the table grid.");
      const legacy = props && oneNative(props, "hMerge"), h = legacy ? attribute(legacy, "val") ?? "continue" : undefined;
      const merge = props && oneNative(props, "vMerge"), value = merge ? attribute(merge, "val") ?? "continue" : undefined;
      if ([h, value].some(value => value !== undefined && !["continue", "restart"].includes(value))) throw new InvalidPackageError("Invalid table merge marker.");
      if (h === "continue") {
        if (!horizontal || horizontal.merge !== value) throw new InvalidPackageError("Horizontal continuation does not match its owner.");
        horizontal.cells.push({ node, parent, span }); horizontal.span += span;
      } else {
        const group = { cells: [{ node, parent, span }], column: cursor, span, merge: value };
        groups.push(group); horizontal = h === "restart" ? group : undefined;
      }
      cursor += span;
    }
    for (const group of groups) {
      let owner: LogicalCell;
      if (group.merge === "continue") {
        const prior = above.get(group.column);
        if (!prior || prior.column !== group.column || prior.columnSpan !== group.span) throw new InvalidPackageError("Vertical continuation does not match its owner.");
        owner = prior; owner.rowSpan++;
      } else { owner = { node: group.cells[0]!.node, row: r, column: group.column, rowSpan: 1, columnSpan: group.span, physical: [] }; owners.push(owner); }
      let column = group.column;
      for (const cell of group.cells) {
        const entry = { ...cell, row: r, column, owner };
        owner.physical.push(entry); physical[r]!.push(entry);
        for (let c = column; c < column + cell.span; c++) {
          budget.charge("work", 1); budget.charge("retainedBytes", 64);
          slots[r]![c] = owner;
        }
        column += cell.span;
      }
      if (group.merge) next.set(group.column, owner);
    }
    if (cursor + after !== columns.length) throw new InvalidPackageError("Row disagrees with its logical table grid.");
    above = next;
  }
  return { rows, columns, owners, physical, slots };
}

type Grid = ReturnType<typeof mergedTableGrid>;
function tag(w: string, name: string, value?: string): string { return `<m:${name} xmlns:m="${w}"${value === undefined ? "" : ` m:val="${value}"`}/>`; }
function fragment(xml: DocumentXmlEditor, node: XmlElement): string { return runElementOpen(node) + xml.sourceXml(node, new Map(), true) + `</${node.name}>`; }
function blocks(xml: DocumentXmlEditor, node: XmlElement): string {
  const props = one(node, "tcPr");
  // Preserve comments, whitespace and processing instructions along with rich blocks.
  const patches = new Map<XmlElement, string>(props ? [[props, ""]] : []);
  for (const child of node.children) if (child !== props) patches.set(child, fragment(xml, child));
  return xml.sourceXml(node, patches, true);
}
function empty(node: XmlElement): boolean {
  return node.children.every(n => n.localName === "tcPr" && n.namespace === node.namespace || n.localName === "p" && n.namespace === node.namespace && n.children.length === 0 && n.attributes.every(a => a.namespace === "http://www.w3.org/2000/xmlns/") && n.content.every(c => c.kind === "text" && !c.text.trim())) && node.content.every(c => c.kind === "element" || c.kind === "text" && !c.text.trim());
}
function cellMarkup(xml: DocumentXmlEditor, node: XmlElement, span: number, merge: "restart" | "continue" | undefined, body: string, width: number | undefined, projected: (node: XmlElement) => readonly XmlElement[], preserveCarriers = true): string {
  const props = one(node, "tcPr", projected);
  const changes = new Map<XmlElement, string>();
  for (const name of ["gridSpan", "hMerge", "vMerge", ...(width === undefined ? [] : ["tcW"])]) {
    const old = props && one(props, name, projected); if (old) changes.set(old, "");
  }
  const additions = (width === undefined ? "" : `<m:tcW xmlns:m="${node.namespace}" m:w="${width}" m:type="dxa"/>`) + (span > 1 ? tag(node.namespace, "gridSpan", String(span)) : "") + (merge ? tag(node.namespace, "vMerge", merge) : "");
  // Span properties precede borders and other cell formatting in schema order.
  const early = ["cnfStyle", "tcW"];
  const next = props && projected(props).find(n => !early.includes(n.localName) && !changes.has(n));
  if (next) changes.set(next, additions + xml.sourceXml(next));
  // Generated cells copy only active native formatting. Unknown branch semantics
  // remain once, with the original physical cell, rather than being duplicated.
  const nativeMarkup = (root: XmlElement): string => {
    const output: string[] = [], pending: { node: XmlElement; closing: boolean }[] = [{ node: root, closing: false }];
    while (pending.length) {
      const frame = pending.pop()!, n = frame.node;
      if (frame.closing) { output.push(`</${n.name}>`); continue; }
      if (n.namespace !== node.namespace) continue;
      output.push(runElementOpen({ ...n, attributes: n.attributes.filter(a => [node.namespace, "http://www.w3.org/XML/1998/namespace", "http://www.w3.org/2000/xmlns/"].includes(a.namespace)) }));
      pending.push({ node: n, closing: true });
      for (const child of [...projected(n)].reverse()) pending.push({ node: child, closing: false });
    }
    return output.join("");
  };
  let inner: string;
  if (preserveCarriers) inner = (props ? xml.sourceXml(props, changes, true) : "") + (next ? "" : additions);
  else {
    const native = props ? projected(props).filter(n => !changes.has(n) || n === next) : [];
    inner = native.map(n => (n === next ? additions : "") + nativeMarkup(n)).join("") + (next ? "" : additions);
  }
  const properties = props && preserveCarriers ? runElementOpen(props) + inner + `</${props.name}>` : `<m:tcPr xmlns:m="${node.namespace}">${inner}</m:tcPr>`;
  return runElementOpen(node) + properties + body + `</${node.name}>`;
}
function width(grid: Grid, start: number, span: number, row: number, projected: (node: XmlElement) => readonly XmlElement[], preferCells = false): number | undefined {
  const widths = grid.columns.slice(start, start + span).map(n => Number(attribute(n, "w")));
  const total = widths.reduce((a, b) => a + b, 0);
  const gridWidth = widths.every(n => Number.isSafeInteger(n) && n > 0) && Number.isSafeInteger(total) ? total : undefined;
  if (!preferCells && gridWidth !== undefined) return gridWidth;
  let sum = 0;
  for (const cell of grid.physical[row]!.filter(p => p.column < start + span && p.column + p.span > start)) {
    const props = one(cell.node, "tcPr", projected), stored = props && one(props, "tcW", projected);
    if (!stored || attribute(stored, "type") !== "dxa") return gridWidth;
    const overlap = Math.min(start + span, cell.column + cell.span) - Math.max(start, cell.column);
    const value = Number(attribute(stored, "w")) * overlap / cell.span;
    if (!Number.isSafeInteger(value) || value < 0) return gridWidth;
    sum += value;
  }
  return Number.isSafeInteger(sum) && sum >= 0 ? sum : gridWidth;
}

export function editMergedTable(xml: DocumentXmlEditor, table: XmlElement, selected: XmlElement, operation: "tables.merge" | "tables.split" | "tables.rows.remove", options: { from?: string | undefined; to?: string | undefined; rows?: number | undefined; cols?: number | undefined; join?: string | undefined; distribute?: string | undefined; index?: number | undefined }, budget: DocumentBudget, projected: (node: XmlElement) => readonly XmlElement[] = node => node.children, removalOwner?: XmlElement): string {
  const grid = mergedTableGrid(table, budget, projected);
  const patches = new Map<XmlElement, string>();
  if (operation === "tables.rows.remove") {
    const r = options.index! - 1;
    if (!grid.rows[r]) throw new SelectionError("missing-selection");
    if (grid.rows.length === 1) throw new InvalidValueError("Removal must retain one row.");
    const crossing = grid.owners.filter(o => o.rowSpan > 1 && o.row <= r && o.row + o.rowSpan > r);
    if (crossing.length && options.join !== "paragraphs") throw new InvalidValueError("Deleting through spans requires an explicit paragraphs join.");
    if (crossing.length) {
      // Joining continuations can cross ranges anchored in neighboring retained cells.
      const pending = [table];
      while (pending.length) {
        const node = pending.pop()!;
        budget.charge("work", 1);
        if (node.namespace === table.namespace && ["fldChar", "bookmarkStart", "bookmarkEnd", "commentRangeStart", "commentRangeEnd", "permStart", "permEnd"].includes(node.localName))
          throw new UnsupportedEditError("Deleting through spans cannot move range markers or complex fields.");
        for (const child of node.children) pending.push(child);
      }
    }
    for (const owner of crossing) {
      const retained = owner.physical.filter(p => p.row !== r), first = retained[0]!;
      const content = owner.physical.filter(p => p.node === owner.node || !empty(p.node)).map(p => blocks(xml, p.node)).join("");
      const retainedRows = new Set<number>();
      for (const p of retained) {
        if (retainedRows.has(p.row)) { patches.set(p.node, ""); continue; }
        retainedRows.add(p.row);
        patches.set(p.node, cellMarkup(xml, p.node, owner.columnSpan, owner.rowSpan > 2 ? p === first ? "restart" : "continue" : undefined, p === first ? content : tag(table.namespace, "p"), width(grid, owner.column, owner.columnSpan, p.row, projected), projected));
      }
    }
    const rowPatches = new Map<XmlElement, string>();
    for (const row of grid.rows) {
      const local = new Map([...patches].filter(([n]) => grid.physical[grid.rows.indexOf(row)]!.some(p => p.node === n)));
      if (local.size) rowPatches.set(row, xml.sourceXml(row, local));
    }
    rowPatches.set(removalOwner ?? grid.rows[r]!, "");
    return xml.sourceXml(table, rowPatches);
  }
  let top: number, left: number, bottom: number, right: number;
  if (operation === "tables.merge") {
    if (selected !== table) throw new InvalidValueError("Merge requires a table anchor and explicit corners.");
    const from = cellCoordinates(options.from!), to = cellCoordinates(options.to!);
    top = from.row - 1; left = from.column - 1; bottom = to.row - 1; right = to.column - 1;
    if (top > bottom || left > right) throw new InvalidValueError("Merge corners must be top-left and bottom-right.");
  } else {
    const owner = grid.owners.find(o => o.node === selected);
    if (!owner) throw new InvalidValueError("Split requires a logical cell anchor.");
    top = owner.row; left = owner.column; bottom = top + owner.rowSpan - 1; right = left + owner.columnSpan - 1;
    if (owner.rowSpan % options.rows! !== 0 || owner.columnSpan % options.cols! !== 0 || owner.rowSpan * owner.columnSpan === 1)
      throw new InvalidValueError("Split dimensions must divide the existing merged grid slots.");
  }
  if (!grid.slots[top]?.[left] || !grid.slots[bottom]?.[right]) throw new SelectionError("missing-selection");
  for (let r = top; r <= bottom; r++) for (let c = left; c <= right; c++) {
    budget.charge("work", 1);
    if (!grid.slots[r]?.[c]) throw new SelectionError("missing-selection");
  }
  const owners = grid.owners.filter(o => o.row <= bottom && o.row + o.rowSpan > top && o.column <= right && o.column + o.columnSpan > left);
  if (owners.some(o => o.row < top || o.column < left || o.row + o.rowSpan - 1 > bottom || o.column + o.columnSpan - 1 > right))
    throw new SelectionError("ambiguous-selection");
  const physical = grid.physical.flat().filter(p => owners.includes(p.owner));
  // A contiguous run retains document order, including cross-cell ranges and
  // fields. A partial multirow rectangle can move content past retained cells.
  const allPhysical = grid.physical.flat(), selectedNodes = new Set(physical.map(p => p.node));
  let hasMarkers = false, outsideCellMarkers = false;
  const pendingMarkers = [{ node: table, inCell: false }];
  while (pendingMarkers.length) {
    const { node, inCell } = pendingMarkers.pop()!;
    budget.charge("work", 1);
    const inside = inCell || node.namespace === table.namespace && node.localName === "tc";
    if (node.namespace === table.namespace && ["fldChar", "bookmarkStart", "bookmarkEnd", "commentRangeStart", "commentRangeEnd", "permStart", "permEnd"].includes(node.localName)) {
      hasMarkers = true; outsideCellMarkers ||= !inside;
    }
    for (const child of projected(node)) pendingMarkers.push({ node: child, inCell: inside });
  }
  const first = allPhysical.findIndex(p => selectedNodes.has(p.node));
  if (outsideCellMarkers || hasMarkers && allPhysical.slice(first, first + physical.length).some(p => !selectedNodes.has(p.node)))
    throw new UnsupportedEditError("Merge edits cannot reorder content across retained range boundaries.");
  // Moving cells across control/binding owners would silently change their scope.
  if (bottom > top && physical.some(p => p.parent !== grid.rows[p.row]))
    throw new UnsupportedEditError("Merge edits cannot cross cell wrapper owners.");
  for (let r = top; r <= bottom; r++) {
    const local = physical.filter(p => p.row === r);
    if (local.some(p => p.parent !== local[0]!.parent)) throw new UnsupportedEditError("Merge edits cannot cross cell wrapper owners.");
  }
  if (operation === "tables.merge") {
    if (options.join === "reject" && physical.some(p => !empty(p.node))) throw new InvalidValueError("Merge content requires paragraphs join.");
    const body = physical.filter(p => !empty(p.node)).map(p => blocks(xml, p.node)).join("") || tag(table.namespace, "p");
    for (let r = top; r <= bottom; r++) {
      const local = physical.filter(p => p.row === r);
      for (const [i, p] of local.entries()) patches.set(p.node, i ? "" : cellMarkup(xml, p.node, right - left + 1, bottom > top ? r === top ? "restart" : "continue" : undefined, r === top ? body : tag(table.namespace, "p"), width(grid, left, right - left + 1, r, projected, true), projected));
    }
  } else {
    const body = physical.filter(p => p.node === selected || !empty(p.node)).map(p => blocks(xml, p.node)).join("");
    let distribution: string[] | undefined;
    if (options.distribute === "paragraphs") {
      const content = physical.filter(p => p.node === selected || !empty(p.node));
      if (content.some(p => p.node.children.some(n => n.localName !== "tcPr" && (n.namespace !== table.namespace || n.localName !== "p")) || p.node.content.some(c => c.kind !== "element" && (c.kind !== "text" || c.text.trim())))) throw new UnsupportedEditError("Paragraph distribution requires only paragraph blocks.");
      distribution = content.flatMap(p => children(p.node, "p").map(n => fragment(xml, n)));
      if (distribution.length !== options.rows! * options.cols!) throw new InvalidValueError("Paragraph distribution requires one paragraph per resulting cell.");
    }
    for (const p of physical) {
      if (p !== physical.find(cell => cell.row === p.row)) { patches.set(p.node, ""); continue; }
      let markup = "";
      const rowStep = (bottom - top + 1) / options.rows!, columnStep = (right - left + 1) / options.cols!;
      const first = (p.row - top) % rowStep === 0;
      for (let c = left; c <= right; c += columnStep) {
        const i = Math.floor((p.row - top) / rowStep) * options.cols! + (c - left) / columnStep;
        const content = first ? distribution ? distribution[i]! : i === 0 ? body : tag(table.namespace, "p") : tag(table.namespace, "p");
        markup += cellMarkup(xml, p.node, columnStep, rowStep > 1 ? first ? "restart" : "continue" : undefined, content, width(grid, c, columnStep, p.row, projected), projected, c === left);
      }
      patches.set(p.node, markup);
    }
  }
  const rowPatches = new Map<XmlElement, string>();
  for (const row of grid.rows) {
    const local = new Map([...patches].filter(([n]) => grid.physical[grid.rows.indexOf(row)]!.some(p => p.node === n)));
    if (local.size) rowPatches.set(row, xml.sourceXml(row, local));
  }
  return xml.sourceXml(table, rowPatches);
}
