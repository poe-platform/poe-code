import type {PagedStorage} from "@poe-code/safe-fs/storage";
import {emptyText, type BackedText, type TextRange} from "./backed-text.js";
import type {BackedJson} from "./backed-json.js";
import type {ExecutionContext} from "./execution.js";
import {plainCharacterWidth, plainCellLeftPadding} from "./plain-table.js";

/** Cells have already been checked for embedded tabs/newlines. Keep column
 * metrics and the current field in caller storage, including very wide tables. */
export async function layoutRetainedPlainTable(value: TextRange, specs: number, headerRows: number, rows: number,
  tree: BackedJson, text: BackedText, storage: PagedStorage, context: ExecutionContext): Promise<TextRange> {
  const columns = (await tree.describe(specs)).children;
  if (!columns || !rows) return value;
  const metrics = storage.allocate(columns * 16);
  let index = 0;
  for await (const spec of tree.children(specs)) {
    const alignment = await tree.smallText((await tree.property(spec + 32, "t"))!, 32);
    const bytes = new Uint8Array(16), view = new DataView(bytes.buffer);
    view.setFloat64(0, 2, true);
    view.setFloat64(8, alignment === "AlignRight" ? 1 : alignment === "AlignCenter" ? 2 : 0, true);
    await storage.write(metrics + index++ * 16, bytes);
  }
  const metric = async (column: number) => {
    const bytes = await storage.read(metrics + column * 16, 16);
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  };
  let column = 0, width = 0, valid = true;
  const measure = async (endRow: boolean) => {
    if (column >= columns) {valid = false; return;}
    const view = await metric(column);
    view.setFloat64(0, Math.max(view.getFloat64(0, true), width + 2), true);
    await storage.write(metrics + column * 16, new Uint8Array(view.buffer, view.byteOffset, 16));
    width = 0; column++;
    if (endRow) {if (column !== columns) valid = false; column = 0;}
  };
  for await (const chunk of text.unicodeChunks(value)) for (const char of chunk) {
    if (char === "\t" || char === "\n") await measure(char === "\n");
    else width += plainCharacterWidth(char);
  }
  await measure(true);
  if (!valid) return value;

  const join = (units: number, parts: number) => {
    if (!Number.isFinite(context.limits.references) && !Number.isFinite(context.limits.retainedBytes)) return;
    context.bound("outputBytes", units);
    if (Number.isFinite(context.limits.retainedBytes)) context.charge("retainedBytes", units * 2);
    context.charge("references", parts);
  };
  const output = emptyText();
  const repeat = async (char: string, count: number) => {
    context.bound("outputBytes", count);
    while (count) {
      const size = Math.min(count, 4096);
      await text.append(output, await text.from([char.repeat(size)])); count -= size;
    }
  };
  let field = emptyText(), buffer = "", row = 0, rowUnits = 0;
  column = 0; width = 0;
  const flush = async () => {await text.append(field, await text.from([buffer])); buffer = "";};
  const emit = async (endRow: boolean) => {
    await flush();
    if (!column) await text.append(output, await text.from([row ? "\n  " : "  "]));
    const view = await metric(column), padding = view.getFloat64(0, true) - width;
    const alignment = view.getFloat64(8, true);
    const left = plainCellLeftPadding(alignment === 1 ? "AlignRight" : alignment === 2 ? "AlignCenter" : "AlignDefault", padding);
    context.bound("outputBytes", field.units + padding);
    if (Number.isFinite(context.limits.retainedBytes)) context.charge("retainedBytes", padding * 2);
    const cellUnits = field.units + left + (endRow ? 0 : padding - left);
    join(cellUnits, 3); rowUnits += cellUnits + (column ? 1 : 0);
    await repeat(" ", left); await text.append(output, field);
    if (!endRow) {await repeat(" ", padding - left); await text.append(output, await text.from([" "]));}
    field = emptyText(); width = 0; column++;
    if (endRow) {
      join(rowUnits, columns); join(rowUnits + 2, 2); rowUnits = 0;
      row++; column = 0;
      if (row === headerRows) {
        let length = columns + 1;
        for (let i = 0; i < columns; i++) length += (await metric(i)).getFloat64(0, true);
        context.bound("outputBytes", length);
        if (Number.isFinite(context.limits.retainedBytes)) context.charge("retainedBytes", length * 2);
        join(length - 2, columns); join(length, 2);
        await text.append(output, await text.from(["\n  "]));
        for (let i = 0; i < columns; i++) {
          if (i) await text.append(output, await text.from([" "]));
          await repeat("-", (await metric(i)).getFloat64(0, true));
        }
      }
    }
  };
  for await (const chunk of text.unicodeChunks(value)) for (const char of chunk) {
    if (char === "\t" || char === "\n") await emit(char === "\n");
    else {buffer += char; width += plainCharacterWidth(char); if (buffer.length >= 4096) await flush();}
  }
  await emit(true);
  return output;
}
