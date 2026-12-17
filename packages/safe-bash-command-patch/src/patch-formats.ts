import { parseEd } from "./patch-ed.js";
import { bufferedLines, bufferedHunks, type PatchLine } from "./unified.js";
import { coordinateLine, type Coordinate } from "./coordinate-line.js";
import { validateSection } from "./hunk-section.js";
import { decodeHeaderPath } from "./patch-path.js";
import { parseUnified,parseUnifiedSection,type FilePatch,type Hunk,type ParsedPatchLine,type PatchInput,type IndexedUnifiedCursor } from "./unified.js";
import { Budget,ToolError } from "safe-bash-diff-engine/shared";
import { equalPatchText, materializeText, terminated, textSize, type PatchText } from "./patch-text.js";

export type PatchFormat = "unified" | "normal" | "context" | "ed";

class Reader {
  readonly input: PatchInput;
  index = 0;
  constructor(input: PatchInput, readonly budget: Budget, admit = true) {
    if (admit) budget.countLines(input.length);
    this.input = input;
  }
  peek(prefix?: number): Promise<string | undefined> { return this.input.read(this.index, prefix); }
  async matches(text: string): Promise<boolean> {
    return this.input.matches ? this.input.matches(this.index, text) : (await this.peek()) === text;
  }
  async take(prefix?: number): Promise<string> {
    this.budget.step();
    { const c = this.budget.checkpoint(); if (c) await c; }
    const line = await this.input.read(this.index++, prefix);
    if (line === undefined) throw new ToolError("truncated patch");
    return line;
  }
  number(coordinate: Coordinate): number {
    const result = coordinate.value;
    if (!Number.isSafeInteger(result)) throw new ToolError(`invalid patch range: ${coordinate.prefix}`);
    if (result > this.budget.limits.maxLines) throw new ToolError("hunk coordinate exceeds line limit");
    return result;
  }
  async content(prefix: string): Promise<PatchText> {
    const position = this.index;
    const line = await this.take(this.input.body ? 2 : undefined);
    if (line !== prefix && !(prefix === " " && line === "")
      && !line.startsWith(`${prefix} `) && !line.startsWith(`${prefix}\t`)) throw new ToolError("malformed patch body prefix");
    const incomplete = await this.matches("\\ No newline at end of file");
    const text = this.input.body ? await this.input.body(position, 2, incomplete, true) : `${line.slice(2)}${incomplete ? "" : "\n"}`;
    if (incomplete) {
      await this.take();
      if (textSize(text) === 0) throw new ToolError("empty incomplete line is not a valid text line");
    }
    return text;
  }
}

function* encoded(line: ParsedPatchLine): Generator<PatchText> {
  yield line.kind;
  yield line.text;
  if (!terminated(line.text)) yield "\n\\ No newline at end of file\n";
}

async function* normal(reader: Reader, target: string | undefined): AsyncGenerator<PatchText> {
  const quoted = JSON.stringify(target ?? "/dev/null");
  yield `--- ${quoted}\n+++ ${quoted}\n`;
  while ((await reader.peek(1)) !== undefined) {
    if ((await reader.peek(1)) === "") { await reader.take(); continue; }
    if (!/^\d/u.test((await reader.peek(1))!)) break;
    const coordinates = await coordinateLine(reader.input, reader.index++, reader.budget);
    const command = /^(\d+)(?:,(\d+))?([acd])(\d+)(?:,(\d+))?$/u.exec(coordinates.shape);
    if (!command) throw new ToolError("malformed normal patch command");
    let field = 0;
    const oldStart = reader.number(coordinates.fields[field++]!);
    const oldLast = command[2] === undefined ? oldStart : reader.number(coordinates.fields[field++]!);
    const newStart = reader.number(coordinates.fields[field++]!);
    const newLast = command[5] === undefined ? newStart : reader.number(coordinates.fields[field++]!);
    const operation = command[3]!;
    if (oldLast < oldStart || newLast < newStart || (operation === "a" && command[2] !== undefined)
      || (operation === "d" && command[5] !== undefined)) throw new ToolError("invalid normal patch range");
    const oldCount = operation === "a" ? 0 : oldLast - oldStart + 1;
    const newCount = operation === "d" ? 0 : newLast - newStart + 1;
    yield `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@\n`;
    for (let index = 0; index < oldCount; index++) yield* encoded({ kind: "-", text: await reader.content("<") });
    if (operation === "c" && await reader.take() !== "---") throw new ToolError("missing normal change separator");
    for (let index = 0; index < newCount; index++) yield* encoded({ kind: "+", text: await reader.content(">") });
  }
}

interface ContextLine { readonly kind: " " | "!" | "-" | "+"; readonly text: PatchText }
interface Range { readonly start: number; readonly last: number; readonly multiple: boolean }

async function contextRange(reader: Reader, old: boolean): Promise<Range> {
  if (reader.index >= reader.input.length) throw new ToolError("truncated patch");
  const coordinates = await coordinateLine(reader.input, reader.index++, reader.budget);
  const match = (old ? /^\*\*\* (\d+)(?:,(\d+))?(?: \*\*\*\*)?$/u : /^--- (\d+)(?:,(\d+))?(?: ----)?$/u).exec(coordinates.shape);
  if (!match) throw new ToolError("malformed context range");
  const start = reader.number(coordinates.fields[0]!);
  const last = match[2] === undefined ? start : reader.number(coordinates.fields[1]!);
  if (last < start || (match[2] !== undefined && start === 0)) throw new ToolError("invalid context range");
  return { start, last, multiple: match[2] !== undefined };
}

interface ContextSide {
  readonly start: number; readonly records: number; readonly length: number;
  readonly common: number; readonly changed: boolean; readonly commonOnly?: boolean;
}

async function contextSide(reader: Reader, old: boolean, range: Range): Promise<ContextSide> {
  const start = reader.index;
  let length = 0, common = 0, changed = false, incomplete = false;
  const count = range.start === 0 ? 0 : range.last - range.start + 1;
  while ((await reader.peek(2)) !== undefined && length < count) {
    const kind = (await reader.peek(2)) === "" ? " " : (await reader.peek(2))![0];
    if (kind !== " " && kind !== "!" && kind !== (old ? "-" : "+")) break;
    if (old && (await reader.peek(2))?.startsWith("--") && /^--- \d+(?:,\d+)?(?: ----)?$/u.test((await coordinateLine(reader.input, reader.index, reader.budget)).shape)) break;
    const text = await reader.content(kind);
    incomplete = !terminated(text);
    length++;
    if (kind === " ") common++;
    changed ||= kind === "!";
    if (length > reader.budget.limits.maxLines) throw new ToolError("context body line limit exceeded");
  }
  if (!old && length === count && incomplete) {
    // GNU accepts surplus markers after the complete new side, preserving its EOF.
    while (await reader.matches("\\ No newline at end of file")) await reader.take();
  }
  return { start, records: length, length, common, changed };
}

async function* contextLines(reader: Reader, side: ContextSide): AsyncGenerator<ContextLine> {
  const replay = new Reader(reader.input, reader.budget, false);
  replay.index = side.start;
  for (let index = 0; index < side.records; index++) {
    const prefix = (await replay.peek(1))!;
    const kind = (prefix === "" ? " " : prefix[0]) as ContextLine["kind"];
    const text = await replay.content(kind);
    if (!side.commonOnly || kind === " ") yield { kind, text };
  }
}

function contextCount(range: Range, lines: ContextSide): number {
  if (!lines.length) {
    if (range.multiple) throw new ToolError("empty context side has a nonempty range");
    return 0;
  }
  if (range.start === 0 || lines.length !== range.last - range.start + 1) throw new ToolError("context body count does not match range");
  return lines.length;
}

async function* context(reader: Reader): AsyncGenerator<PatchText> {
  while ((await reader.peek(1)) !== undefined) {
    const header = await reader.take();
    if (header === "") continue;
    if (/^diff -[^ ]+ /u.test(header)) { yield `${header}\n`; continue; }
    if (!header.startsWith("*** ")) throw new ToolError("expected context file header");
    const next = await reader.take();
    if (!next.startsWith("--- ")) throw new ToolError("expected new context file header");
    yield `--- ${header.slice(4)}\n+++ ${next.slice(4)}\n`;
    let hunks = 0;
    while ((await reader.peek(16))?.startsWith("***************")) {
      const position = reader.index;
      const delimiter = await reader.take(reader.input.body ? 16 : undefined);
      const section = reader.input.body ? await reader.input.body(position, 15, true) : delimiter.slice(15);
      await validateSection(section, reader.budget, "malformed context hunk separator");
      if (++hunks > reader.budget.limits.maxHunks) throw new ToolError("hunk limit exceeded");
      const oldRange = await contextRange(reader, true);
      let oldLines = await contextSide(reader, true, oldRange);
      const newRange = await contextRange(reader, false);
      let newLines = await contextSide(reader, false, newRange);
      if (!oldLines.length) {
        if (newLines.changed) throw new ToolError("missing old changed context body");
        oldLines = { ...newLines, length: newLines.common, commonOnly: true };
      }
      if (!newLines.length) {
        if (oldLines.changed) throw new ToolError("missing new changed context body");
        newLines = { ...oldLines, length: oldLines.common, commonOnly: true };
      }
      const oldCount = contextCount(oldRange, oldLines);
      const newCount = contextCount(newRange, newLines);
      yield `@@ -${oldRange.start},${oldCount} +${newRange.start},${newCount} @@`;
      yield section; yield "\n";
      const oldIterator = contextLines(reader, oldLines), newIterator = contextLines(reader, newLines);
      try {
        let oldLine = await oldIterator.next(), newLine = await newIterator.next();
        while (!oldLine.done || !newLine.done) {
          let oldChanged = false, newChanged = false;
          while (!oldLine.done && oldLine.value.kind !== " ") {
            oldChanged ||= oldLine.value.kind === "!";
            yield* encoded({ kind: "-", text: oldLine.value.text });
            reader.budget.step();
            { const c = reader.budget.checkpoint(); if (c) await c; }
            oldLine = await oldIterator.next();
          }
          while (!newLine.done && newLine.value.kind !== " ") {
            newChanged ||= newLine.value.kind === "!";
            yield* encoded({ kind: "+", text: newLine.value.text });
            reader.budget.step();
            { const c = reader.budget.checkpoint(); if (c) await c; }
            newLine = await newIterator.next();
          }
          if (oldChanged !== newChanged) throw new ToolError("unpaired changed context group");
          if (!oldLine.done || !newLine.done) {
            if (oldLine.done || newLine.done || !await equalPatchText(oldLine.value.text, newLine.value.text, reader.budget)) throw new ToolError("context halves disagree");
            yield* encoded({ kind: " ", text: oldLine.value.text });
            oldLine = await oldIterator.next(); newLine = await newIterator.next();
          }
        }
      } finally { await oldIterator.return(undefined); await newIterator.return(undefined); }
    }
    if (!hunks) throw new ToolError("context file patch has no hunks");
    break;
  }
}

export interface ParseProgress { error?: unknown }

export async function parsePatch(text: string | PatchInput, budget: Budget, format: PatchFormat | undefined, target: string | undefined, progress?: ParseProgress,
  convert?: (source: AsyncIterable<string>) => Promise<FilePatch[]>): Promise<FilePatch[]> {
  return parsePatchWith<PatchLine[]>(text, budget, format, target, {
    unified: cursor => parseUnifiedSection(cursor, budget),
    ed: (cursor, target) => parseEd(cursor, budget, target, bufferedLines, () => bufferedHunks<PatchLine[]>()),
    converted: async source => {
      const strings = { async *[Symbol.asyncIterator]() {
        for await (const chunk of source) yield await materializeText(chunk);
      } };
      if (convert) return convert(strings);
      const chunks: string[] = [];
      for await (const chunk of strings) chunks.push(chunk);
      return parseUnified(chunks.join(""), budget);
    },
  }, progress);
}

export interface PatchParsers<Lines, Hunks = Hunk<Lines>[]> {
  ed(cursor: IndexedUnifiedCursor, target: string | undefined): Promise<FilePatch<Lines, Hunks>[]>;
  unified(cursor: IndexedUnifiedCursor): Promise<FilePatch<Lines, Hunks>[]>;
  converted(source: AsyncIterable<PatchText>): Promise<FilePatch<Lines, Hunks>[]>;
}

export async function parsePatchWith<Lines, Hunks = Hunk<Lines>[]>(text: string | PatchInput, budget: Budget, format: PatchFormat | undefined,
  target: string | undefined, parsers: PatchParsers<Lines, Hunks>, progress?: ParseProgress): Promise<FilePatch<Lines, Hunks>[]> {
  if (typeof text === "string" && text && !text.endsWith("\n")) throw new ToolError("patch is truncated: missing final LF");
  let reader: Reader;
  if (typeof text === "string") {
    const lines = (await budget.split(text)).map(line => line.slice(0, -1));
    reader = new Reader({ length: lines.length, async read(index) { return lines[index]; } }, budget, false);
  } else reader = new Reader(text, budget);
  const patches: FilePatch<Lines, Hunks>[] = [];
  let convertedBytes = 0;
  let skippedText = false;
  let prerequisite: string | undefined;
  let indexPath: string | undefined;
  while ((await reader.peek(1)) !== undefined) {
    try {
      if ((await reader.peek(1)) === "") { await reader.take(); continue; }
      if ((await reader.peek(7)) === "Prereq:") {
        prerequisite = /^[ \t\r\v\f]*([^ \t\r\n\v\f]+)/u.exec((await reader.take()).slice(7))?.[1];
        continue;
      }
      if (!progress && patches.length && (await reader.peek(8))!.startsWith("-") && !(await reader.peek(8))!.startsWith("---")) {
        throw new ToolError("unexpected deletion outside a patch hunk");
      }
      if ((await reader.peek(8)) === "---" || !/^(?:Index: |diff |index |---|\*\*\*|@@|[+\\<>]|\d)/u.test((await reader.peek(8))!)) {
        await reader.take(8);
        skippedText = true;
        continue;
      }
      if ((await reader.peek(8))?.startsWith("Index: ")) {
        indexPath = decodeHeaderPath((await reader.take()).slice(7));
        if ((await reader.peek(1)) === "=" && /^=+$/u.test((await reader.peek()) ?? "")) await reader.take();
        continue;
      }
      const start = reader.index;
      while (/^diff /u.test((await reader.peek(8)) ?? "")) await reader.take();
      const first = (await reader.peek(8)) ?? "";
      const numeric = /^\d/u.test(first);
      const ed = numeric && ["0a", "0c", "0d", "0,0a", "0,0c", "0,0d"].includes((await coordinateLine(reader.input, reader.index, budget)).shape);
      const detected: PatchFormat = first.startsWith("*** ") ? "context" : ed ? "ed" : numeric ? "normal" : "unified";
      if (format && detected !== format) throw new ToolError(`patch format is ${detected}, not requested ${format}`);
      const firstPatch = patches.length;
      if (detected === "ed") {
        patches.push(...(await parsers.ed(reader, target ?? indexPath)).map(patch => ({ ...patch, ...(indexPath === undefined ? {} : { indexPath }) })));
      } else if (detected === "unified") {
        reader.index = start;
        patches.push(...(await parsers.unified(reader)).map(patch => ({ ...patch, ...(indexPath === undefined ? {} : { indexPath }) })));
      } else {
        if (detected === "context") reader.index = start;
        const source = detected === "normal" ? normal(reader, target ?? indexPath) : context(reader);
        const converted = { async *[Symbol.asyncIterator]() {
          for await (const chunk of source) { convertedBytes += textSize(chunk); yield chunk; }
          // Complete format validation before reporting the converted-byte quota.
          if (convertedBytes > budget.limits.maxInputBytes * 2 + 16_384) throw new ToolError("converted patch byte limit exceeded");
        } };
        const parsed = await parsers.converted(converted);
        patches.push(...parsed.map(patch => ({ ...patch, format: detected,
          ...(indexPath === undefined ? {} : { indexPath }),
          ...(detected === "normal" && target === undefined && indexPath === undefined ? { unlocated: true } : {}) })));
      }
      if (prerequisite !== undefined) {
        for (let index = firstPatch; index < patches.length; index++) patches[index] = { ...patches[index]!, prerequisite };
      }
      prerequisite = undefined;
      indexPath = undefined;
    } catch (error) {
      if (!progress || !(error instanceof ToolError) || /limit|budget|filename|path|escape/u.test(error.message)) throw error;
      progress.error = error;
      break;
    }
  }
  if (skippedText && !patches.length && !progress?.error) throw new ToolError("**** Only garbage was found in the patch input.");
  return patches;
}
