import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedXml } from "@poe-code/office-xml";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import { odtLength } from "./odt-length.js";

/** Resolve authored table geometry with style definitions retained in caller storage. */
export async function retainOdtDocxTableWidths(xml: RetainedXml, stylesXml: RetainedXml | undefined, storage: PagedStorage, signal: AbortSignal) {
  const content = new OfficeXml(xml, storage, signal), definitions = stylesXml ? new OfficeXml(stylesXml, storage, signal) : undefined;
  await content.retain();
  if (definitions) await definitions.retain();
  const tableStyles = new SpanMap(storage, signal), columnStyles = new SpanMap(storage, signal), rowStyles = new SpanMap(storage, signal);
  const positions = new IntegerTable(storage), sizes = new IntegerTable(storage), cells = new IntegerTable(storage), rows = new IntegerTable(storage), minimumRows = new IntegerTable(storage);
  const keptRows = new IntegerTable(storage);
  const spans = new IntegerTable(storage), merges = new IntegerTable(storage), repeats = new IntegerTable(storage);
  let styleCount = 0;
  const attribute = async (source: OfficeXml, element: OfficeElement, name: string, maximum = 64) => {
    const range = await source.attribute(element, name);
    if (!range) return undefined;
    if (range.length > maximum) throw new Error("Invalid ODT table width attribute");
    let value = "";
    const decoder = new TextDecoder();
    for await (const bytes of source.xml.value(range, true)) value += decoder.decode(bytes, {stream: true});
    return value + decoder.decode();
  };
  const retain = async (value: string) => {
    const bytes = new TextEncoder().encode(value);
    return {position: await storage.append(bytes), size: bytes.length};
  };
  type Style = {width?: number; relative?: number; height?: number; minimumHeight?: number; keepTogether?: string; alignment?: string; parent?: string};
  for (const source of [definitions, content]) if (source) {
    for await (const style of source.elements(0, source.count, ["style"], true)) {
      const family = await attribute(source, style, "family");
      if (family !== "table" && family !== "table-column" && family !== "table-row") continue;
      const name = await attribute(source, style, "name", 4096);
      if (name === undefined) continue;
      const properties: Style = {};
      for await (const property of source.elements(style.open + 1, style.end, [`${family}-properties`], true)) {
        const width = await attribute(source, property, family === "table" ? "width" : "column-width");
        if (width !== undefined) properties.width = odtLength(width);
        const alignment = await attribute(source, property, "align");
        if (family === "table" && alignment !== undefined) properties.alignment = alignment;
        const height = await attribute(source, property, "row-height");
        if (family === "table-row" && height !== undefined) {
          properties.height = Math.round(odtLength(height) * 20);
          if (!Number.isSafeInteger(properties.height) || properties.height <= 0) throw new Error("Invalid ODT row height");
        }
        const minimum = await attribute(source, property, "min-row-height");
        if (family === "table-row" && minimum !== undefined) {
          const points = odtLength(minimum);
          properties.minimumHeight = Math.round(points * 20);
          if (!Number.isSafeInteger(properties.minimumHeight) || points < 0) throw new Error("Invalid ODT minimum row height");
        }
        const keepTogether = await attribute(source, property, "keep-together");
        if (family === "table-row" && keepTogether !== undefined) properties.keepTogether = keepTogether;
        const relative = await attribute(source, property, "rel-column-width");
        if (relative?.endsWith("*")) properties.relative = Number(relative.slice(0, -1));
      }
      if (properties.width !== undefined && properties.width <= 0 || properties.relative !== undefined && (!Number.isFinite(properties.relative) || properties.relative <= 0))
        throw new Error("Invalid ODT table width");
      const parent = await attribute(source, style, "parent-style-name", 4096);
      if (parent !== undefined) properties.parent = parent;
      await (family === "table" ? tableStyles : family === "table-column" ? columnStyles : rowStyles).set(await retain(name), await retain(JSON.stringify(properties)));
      styleCount++;
    }
  }
  const resolve = async (element: OfficeElement, styles: SpanMap) => {
    let name = await attribute(content, element, "style-name", 4096), remaining = styleCount + 1;
    const result: Style = {};
    while (name !== undefined) {
      signal.throwIfAborted();
      if (!remaining--) throw new Error("Cyclic ODT style inheritance");
      const span = await styles.get(await retain(name));
      if (!span) break;
      const style = JSON.parse(new TextDecoder().decode(await storage.read(span.position, span.size))) as Style;
      if (style.width !== undefined) result.width ??= style.width;
      if (style.height !== undefined) result.height ??= style.height;
      if (style.minimumHeight !== undefined) result.minimumHeight ??= style.minimumHeight;
      if (style.keepTogether !== undefined) result.keepTogether ??= style.keepTogether;
      if (style.relative !== undefined) result.relative ??= style.relative;
      if (style.alignment !== undefined) result.alignment ??= style.alignment;
      name = style.parent;
    }
    return result;
  };
  for await (const row of content.elements(0, content.count, ["table-row"], true)) {
    const {height, minimumHeight, keepTogether} = await resolve(row, rowStyles);
    if (keepTogether === "always") await keptRows.set(BigInt(row.name.start), 1n);
    if (height !== undefined) await rows.set(BigInt(row.name.start), BigInt(height));
    if (minimumHeight !== undefined) await minimumRows.set(BigInt(row.name.start), BigInt(minimumHeight));
  }
  for await (const cell of content.elements(0, content.count, ["table-cell"], true)) {
    const repeat = Number(await attribute(content, cell, "number-columns-repeated") ?? 1);
    if (!Number.isSafeInteger(repeat) || repeat < 1 || repeat > 63) throw new Error("Unsupported ODT cell repetition: expected 1 to 63 columns");
    if (repeat > 1) await repeats.set(BigInt(cell.name.start), BigInt(repeat));
    const span = Number(await attribute(content, cell, "number-columns-spanned") ?? 1);
    if (!Number.isSafeInteger(span) || span < 1 || span > 63) throw new Error("Unsupported ODT cell span: expected 1 to 63 columns");
    if (span > 1) await spans.set(BigInt(cell.name.start), BigInt(span));
  }
  for await (const table of content.elements(0, content.count, ["table"])) {
    // As in the retained block reader, track one owner at each merged column.
    // Only the first covered slot becomes a DOCX continuation cell.
    const active: ({end: number; columns: number} | undefined)[] = [];
    let rowNumber = 0;
    for await (const row of content.elements(table.open + 1, table.end, ["table-row"])) {
      rowNumber++;
      let column = 0, covered = 0;
      for await (const cell of content.elements(row.open + 1, row.end, ["table-cell", "covered-table-cell"], true)) {
        const key = BigInt(cell.name.start);
        if (await content.name(cell.name) === "covered-table-cell") {
          if (covered) { covered--; continue; }
          const owner = active[column];
          if (!owner || owner.end < rowNumber) throw new Error("Invalid ODT covered cell");
          await merges.set(key, 2n);
          if (owner.columns > 1) await spans.set(key, BigInt(owner.columns));
          covered = owner.columns - 1;
          column += owner.columns;
          continue;
        }
        if (covered) throw new Error("Unsupported ODT table grid: missing covered cell");
        const span = Number(await spans.get(key) ?? 1n);
        const repeat = Number(await repeats.get(key) ?? 1n);
        if (column + span * repeat > 63) throw new Error("Unsupported ODT table grid");
        for (let slot = column; slot < column + span * repeat; slot++) {
          if ((active[slot]?.end ?? 0) >= rowNumber) throw new Error("Overlapping ODT cell merge");
        }
        const rowSpan = Number(await attribute(content, cell, "number-rows-spanned") ?? 1);
        if (!Number.isSafeInteger(rowSpan) || rowSpan < 1 || !Number.isSafeInteger(rowNumber + rowSpan))
          throw new Error("Invalid ODT row span");
        if (rowSpan > 1) {
          const owner = {end: rowNumber + rowSpan - 1, columns: span};
          for (let slot = column; slot < column + span * repeat; slot++) active[slot] = owner;
          await merges.set(key, 1n);
        }
        covered = (span - 1) * repeat;
        column += span * repeat;
      }
      if (covered || active.some((owner, slot) => slot >= column && owner && owner.end >= rowNumber))
        throw new Error("Unsupported ODT table grid: missing covered cell");
    }
    if (active.some(owner => owner && owner.end > rowNumber)) throw new Error("Invalid ODT row span");
    const {width: total, alignment} = await resolve(table, tableStyles);
    const justification = alignment === "left" || alignment === "center" || alignment === "right" ? `<w:jc w:val="${alignment}"/>` : "";
    // Alignment does not require an authored width or a fixed grid.
    if (justification) {
      const properties = await retain(`<w:tblPr>${justification}</w:tblPr>`);
      await positions.set(BigInt(table.name.start), BigInt(properties.position));
      await sizes.set(BigInt(table.name.start), BigInt(properties.size));
    }
    // Keep implicit tables on the existing automatic layout path.
    if (total === undefined) continue;
    const grid: Style[] = [];
    for await (const column of content.elements(table.open + 1, table.end, ["table-column"], true)) {
      const repeats = Number(await attribute(content, column, "number-columns-repeated") ?? 1);
      if (!Number.isSafeInteger(repeats) || repeats < 1 || grid.length + repeats > 63)
        throw new Error("Unsupported ODT table grid: expected at most 63 columns");
      const style = await resolve(column, columnStyles);
      for (let repeat = 0; repeat < repeats; repeat++) grid.push(style);
    }
    if (!grid.length) for await (const row of content.elements(table.open + 1, table.end, ["table-row"])) {
      for await (const cell of content.elements(row.open + 1, row.end, ["table-cell"], true)) {
        const span = Number(await spans.get(BigInt(cell.name.start)) ?? 1n);
        const repeat = Number(await repeats.get(BigInt(cell.name.start)) ?? 1n);
        if (grid.length + span * repeat > 63) throw new Error("Unsupported ODT table grid: expected at most 63 columns");
        for (let covered = 0; covered < span * repeat; covered++) grid.push({});
      }
      break;
    }
    if (!grid.length) continue;
    const specified = grid.reduce((sum, column) => sum + (column.width ?? 0), 0);
    const missing = grid.filter(column => column.width === undefined).length;
    const weights = grid.every(column => column.relative !== undefined) ? grid.map(column => column.relative!) :
      grid.map(column => column.width ?? (total - specified) / missing);
    const sum = weights.reduce((sum, width) => sum + width, 0), twips = Math.round(total * 20);
    if (!Number.isSafeInteger(twips) || twips <= 0 || !Number.isFinite(sum) || weights.some(width => !Number.isFinite(width) || width <= 0))
      throw new Error("Invalid ODT table width");
    let edge = 0, previous = 0;
    const widths = weights.map(weight => {
      edge += weight;
      const next = Math.round(twips * edge / sum), width = next - previous;
      previous = next;
      return width;
    });
    if (widths.some(width => width <= 0)) throw new Error("Invalid ODT table width");
    const properties = await retain(`<w:tblPr><w:tblW w:w="${twips}" w:type="dxa"/>${justification}<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${widths.map(width => `<w:gridCol w:w="${width}"/>`).join("")}</w:tblGrid>`);
    await positions.set(BigInt(table.name.start), BigInt(properties.position));
    await sizes.set(BigInt(table.name.start), BigInt(properties.size));
    for await (const row of content.elements(table.open + 1, table.end, ["table-row"])) {
      let column = 0;
      for await (const cell of content.elements(row.open + 1, row.end, ["table-cell", "covered-table-cell"], true)) {
        if (await content.name(cell.name) === "covered-table-cell" && await merges.get(BigInt(cell.name.start)) !== 2n) continue;
        const span = Number(await spans.get(BigInt(cell.name.start)) ?? 1n);
        const repeat = Number(await repeats.get(BigInt(cell.name.start)) ?? 1n);
        if (column + span * repeat > widths.length) throw new Error("Unsupported ODT table grid");
        for (let occurrence = 0; occurrence < repeat; occurrence++) {
          const width = widths.slice(column, column + span).reduce((sum, width) => sum + width, 0);
          column += span;
          await cells.set(BigInt(cell.name.start * 64 + occurrence), BigInt(width));
        }
      }
    }
  }
  return {positions, sizes, cells, spans, merges, repeats, rows, minimumRows, keptRows};
}
