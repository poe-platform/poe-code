import { utf8ByteLength, bytesFrom } from "safe-bash-byte-engine";
import type { ColumnDefinition } from "./options.js";
import type { Cell } from "./display.js";
import { ColumnBudget } from "./internal.js";
import type { Tree } from "./tree.js";

export class PackedRows implements Iterable<Cell[]> {
  length = 0;
  private readonly pages: Uint32Array[] = [];
  private wordOffset = 16_384;
  private readonly texts: string[] = [];
  private parts: string[] = [];
  private characters = 0;

  constructor(private readonly budget: ColumnBudget) {}

  private word(value: number): void {
    this.budget.check(value, 0xffff_ffff, "packed metadata");
    if (this.wordOffset === 16_384) {
      this.pages.push(new Uint32Array(16_384));
      this.wordOffset = 0;
    }
    this.pages[this.pages.length - 1]![this.wordOffset++] = value;
  }

  push(row: readonly Cell[]): void {
    this.budget.context.signal.throwIfAborted();
    this.word(row.length);
    for (const entry of row) {
      this.budget.context.signal.throwIfAborted();
      this.word(entry.text.length);
      this.word(entry.width);
      if (entry.text.length) {
        this.parts.push(entry.text);
        this.characters += entry.text.length;
      }
    }
    this.length++;
    // Flush only between rows, so even an oversized cell stays in one chunk.
    if (this.characters >= 32_768) this.flushText();
  }

  private flushText(): void {
    if (!this.characters) return;
    this.texts.push(this.parts.join(""));
    this.parts = [];
    this.characters = 0;
  }

  *[Symbol.iterator](): Iterator<Cell[]> {
    this.budget.context.signal.throwIfAborted();
    this.flushText();
    let page = 0, offset = 0, chunk = 0, character = 0;
    const word = (): number => {
      if (offset === 16_384) { page++; offset = 0; }
      return this.pages[page]![offset++]!;
    };
    for (let index = 0; index < this.length; index++) {
      this.budget.context.signal.throwIfAborted();
      const count = word(), row: Cell[] = [];
      for (let cell = 0; cell < count; cell++) {
        this.budget.context.signal.throwIfAborted();
        const length = word(), width = word();
        let text = "";
        if (length) {
          if (character === this.texts[chunk]!.length) { chunk++; character = 0; }
          text = this.texts[chunk]!.slice(character, character + length);
          character += length;
        }
        row.push({ text, width });
      }
      yield row;
    }
  }
}

async function jsonName(value: string, budget: ColumnBudget): Promise<string> {
  let result = '"', chunk = "";
  for (const character of value) {
    // Admit normalization and escaping before allocating either representation.
    { const w = budget.work(character.length * 2); if (w) await w; }
    chunk += character >= "A" && character <= "Z" ? character.toLowerCase() : character;
    // Iterating scalars keeps surrogate pairs intact at chunk boundaries.
    if (chunk.length >= 1024) {
      result += JSON.stringify(chunk).slice(1, -1);
      chunk = "";
    }
  }
  return result + JSON.stringify(chunk).slice(1, -1) + '"';
}

async function jsonString(text: string, budget: ColumnBudget): Promise<string> {
  let size = 2; // Surrounding quotes.
  for (const character of text) {
    { const s = budget.step(); if (s) await s; }
    const point = character.codePointAt(0)!;
    size += character === '"' || character === "\\" || "\b\t\n\f\r".includes(character) ? 2
      : point < 0x20 || point >= 0xd800 && point <= 0xdfff ? 6 : utf8ByteLength(character);
    // Admit the escaped representation before JSON.stringify allocates it.
    budget.checkOutput(size, "output");
  }
  return JSON.stringify(text);
}

export async function jsonOutput(rows: readonly Cell[][], names: readonly string[], tableName: string, budget: ColumnBudget, columns: readonly number[] = names.map((_, index) => index), definitions: readonly ColumnDefinition[] = [], tree?: Tree): Promise<void> {
  { const w = budget.work(names.length); if (w) await w; }
  const keys: string[] = [];
  for (const index of columns) keys.push(await jsonName(names[index] ?? "", budget));
  await budget.text(`{\n   ${await jsonName(tableName, budget)}: [\n`);
  // Tree metadata admission covers this stack. Keep traversal iterative and
  // emit indentation through the budget rather than retaining depth-sized strings.
  const stack: { indices: readonly number[] | undefined; position: number; childrenOpen: boolean }[] = [
    { indices: tree?.roots, position: 0, childrenOpen: false },
  ];
  while (stack.length) {
    const frame = stack[stack.length - 1]!, depth = stack.length - 1;
    const count = frame.indices?.length ?? rows.length;
    if (frame.position === count) { stack.pop(); continue; }
    { const s = budget.step(); if (s) await s; }
    if (frame.childrenOpen) {
      if (depth) await budget.padding(depth * 6);
      await budget.text("         ]\n");
      frame.childrenOpen = false;
    } else {
      const rowIndex = frame.indices?.[frame.position] ?? frame.position;
      const row = rows[rowIndex]!, children = tree?.children[rowIndex];
      if (!frame.position && depth) await budget.padding(depth * 6);
      await budget.text(frame.position ? "{\n" : "      {\n");
      if (!keys.length) await budget.text("\n");
      for (let index = 0; index < keys.length; index++) {
        { const s = budget.step(); if (s) await s; }
        const entry = row[columns[index]!];
        const text = entry?.text ?? "";
        const type = definitions[columns[index]!]?.jsonType ?? "string";
        let value: string;
        if (type === "number") value = text || "null";
        else if (type === "boolean") value = !text || "0Nn".includes(text[0]!) ? "false" : "true";
        else value = text ? await jsonString(text, budget) : "null";
        // Without a custom wrap callback both array types contain one string.
        const array = type === "array-string" || type === "array-number";
        if (array && depth) {
          await budget.padding(depth * 6);
          await budget.text(`         ${keys[index]}: [\n`);
          await budget.padding(depth * 6);
          await budget.text(`             ${value}\n`);
          await budget.padding(depth * 6);
          await budget.text(`         ]${index + 1 < keys.length || children?.length ? "," : ""}\n`);
        } else {
          if (array) value = `[\n             ${value}\n         ]`;
          if (depth) await budget.padding(depth * 6);
          await budget.text(`         ${keys[index]}: ${value}${index + 1 < keys.length || children?.length ? "," : ""}\n`);
        }
      }
      if (children?.length) {
        if (depth) await budget.padding(depth * 6);
        await budget.text('         "children": [\n');
        frame.childrenOpen = true;
        stack.push({ indices: children, position: 0, childrenOpen: false });
        continue;
      }
    }
    if (depth) await budget.padding(depth * 6);
    await budget.text(`      }${++frame.position < count ? "," : "\n"}`);
  }
  await budget.text(`${rows.length ? "" : "\n"}   ]\n}\n`);
}

class TailPadding {
  private readonly sizes: number[] = [];
  private readonly next: number[] = [];
  private separatorBytes: Uint8Array | undefined;
  private constructor(readonly widths: readonly number[], readonly separator: string, readonly separatorSize: number) {}

  static async create(widths: readonly number[], separator: string, budget: ColumnBudget): Promise<TailPadding> {
    { const w = budget.work(widths.length); if (w) await w; }
    const padding = new TailPadding(widths, separator, utf8ByteLength(separator));
    const last = widths.length - 1;
    padding.sizes[last] = 0;
    padding.next[last] = last;
    for (let index = last - 1; index >= 0; index--) {
      { const s = budget.step(); if (s) await s; }
      const size = widths[index]! + padding.separatorSize;
      padding.sizes[index] = Math.min(budget.columnLimits.maxOutputBytes + 1, size + padding.sizes[index + 1]!);
      padding.next[index] = size ? index : padding.next[index + 1]!;
    }
    return padding;
  }

  async emit(row: readonly Cell[], budget: ColumnBudget): Promise<void> {
    const start = row.length, last = this.widths.length - 1;
    if (start > last) return;
    const gap = start ? this.widths[start - 1]! - row[start - 1]!.width : 0;
    const size = start ? gap + this.separatorSize + this.sizes[start]! : this.sizes[0]!;
    if (!size) return;
    budget.checkOutput(size);
    { const w = budget.work(size); if (w) await w; }
    this.separatorBytes ??= bytesFrom(this.separator);
    let buffer = new Uint8Array(Math.min(size, ColumnBudget.outputChunkBytes)), used = 0;
    const flush = async (): Promise<void> => {
      if (!used) return;
      await budget.chunk(buffer.subarray(0, used));
      buffer = new Uint8Array(Math.min(size, ColumnBudget.outputChunkBytes));
      used = 0;
    };
    const append = async (count: number, bytes?: Uint8Array): Promise<void> => {
      let offset = 0;
      while (offset < count) {
        const length = Math.min(count - offset, buffer.length - used);
        if (bytes) buffer.set(bytes.subarray(offset, offset + length), used);
        else buffer.fill(32, used, used + length);
        offset += length;
        used += length;
        if (used === buffer.length) await flush();
      }
    };
    if (start) {
      await append(gap);
      await append(this.separatorSize, this.separatorBytes);
    }
    for (let index = this.next[start]!; index < last; index = this.next[index + 1]!) {
      await append(this.widths[index]!);
      await append(this.separatorSize, this.separatorBytes);
    }
    await flush();
  }
}

export async function tableOutput(rows: Iterable<readonly Cell[]> & { readonly length: number }, widths: readonly number[], separator: string, budget: ColumnBudget): Promise<void> {
  if (!rows.length) return;
  const padding = await TailPadding.create(widths, separator, budget);
  const unlimited = budget.columnLimits.maxOutputBytes === Infinity && budget.columnLimits.maxSteps === Infinity;
  let batch = "", first = true;
  for (const row of rows) {
    if (!unlimited || first || row.length < widths.length) {
      first = false;
      if (batch) { await budget.text(batch); batch = ""; }
      for (let index = 0; index < row.length; index++) {
        const entry = row[index]!;
        await budget.text(entry.text);
        if (index + 1 < row.length) {
          await budget.padding(widths[index]! - entry.width);
          await budget.text(separator);
        }
      }
      await padding.emit(row, budget);
      await budget.text("\n");
      continue;
    }
    let line = "";
    for (let index = 0; index < row.length; index++) {
      const entry = row[index]!;
      line += entry.text;
      if (index + 1 < row.length) {
        const pad = widths[index]! - entry.width;
        { const w = budget.work(pad); if (w) await w; }
        if (pad > 0) line += " ".repeat(pad);
        line += separator;
      }
    }
    line += "\n";
    batch += line;
    if (batch.length >= ColumnBudget.outputChunkBytes) {
      await budget.text(batch);
      batch = "";
    }
  }
  if (batch) await budget.text(batch);
  await budget.flushOutput();
}
