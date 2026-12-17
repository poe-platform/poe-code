import type { ByteSource } from "safe-bash-contracts";
import { IndexedDocument } from "safe-bash-diff-engine/document";
import type { ParsedFile as PatchFile } from "./parser.js";
import { equalText, type PatchText } from "./stored-text.js";
import { PatchError, type Work } from "./shared.js";

interface Record { start: number; end: number; ending: string; text?: PatchText }

async function record(document: IndexedDocument, index: number): Promise<Record> {
  const bounds = await document.line(index);
  const tail = await document.data.read(8 + Math.max(bounds.start, bounds.end - 2), Math.min(2, bounds.end - bounds.start));
  const ending = tail.at(-1) === 10 ? tail.at(-2) === 13 ? "\r\n" : "\n" : tail.at(-1) === 13 ? "\r" : "";
  return { start: bounds.start, end: bounds.end - ending.length, ending };
}

async function matches(document: IndexedDocument, index: number, expected: PatchText, pass: number, work: Work): Promise<boolean> {
  const bounds = await record(document, index);
  return equalText({ document, start: bounds.start, end: bounds.end }, expected, pass, work);
}

async function find(document: IndexedDocument, pattern: { readonly length: number; readonly first?: PatchText | undefined } & (Iterable<PatchText> | AsyncIterable<PatchText>), start: number, eof: boolean, work: Work): Promise<number> {
  if (!pattern.length) return start;
  const last = document.length - pattern.length;
  const first = eof ? last : start;
  if (first < start || first > last) return -1;
  let pass = 0;
  const target = pattern.first;
  if (!eof && pattern.length === 1 && target !== undefined && typeof target !== "string"
    && target.end - target.start <= 4096 && work.limits.maxWork === Infinity
    && document.validUtf8 && target.document.validUtf8) {
    const expected = await target.document.data.read(8 + target.start, target.end - target.start);
    let line = start, matched = 0, carriageReturn = false;
    for await (const bytes of document.range((await document.line(start)).start, document.size)) {
      work.check();
      for (let i = 0; i < bytes.length; i++) {
        const byte = bytes[i]!;
        if (carriageReturn && byte === 10) { carriageReturn = false; continue; }
        carriageReturn = byte === 13;
        if (byte === 10 || carriageReturn) {
          if (matched === expected.length) return line;
          line++; matched = 0;
        } else if (matched >= 0) {
          matched = matched < expected.length && byte === expected[matched] ? matched + 1 : -1;
        }
      }
    }
    if (line <= last && matched === expected.length) return line;
    pass = 1;
  }
  for (; pass < 4; pass++) for (let candidate = first; candidate <= last; candidate++) {
    await work.charge(1);
    let equal = true;
    let offset = 0;
    for await (const expected of pattern) {
      if (!await matches(document, candidate + offset++, expected, pass, work)) { equal = false; break; }
    }
    if (equal) return candidate;
  }
  return -1;
}

async function* records(file: PatchFile<PatchText>, original: IndexedDocument | undefined, work: Work, ending: string): AsyncGenerator<Record> {
  if (file.kind === "add") {
    for await (const value of file.added) { await work.charge(1); yield { start: 0, end: 0, ending: "\n", text: value }; }
    return;
  }
  const old = original!;
  let cursor = 0, emitted = 0;
  let appends = false;
  for await (const hunk of file.hunks) {
    let anchorPosition: number | undefined;
    for await (const anchor of hunk.anchors) {
      const position = await find(old, [anchor], cursor, false, work);
      if (position < 0) throw new PatchError(`context anchor not found: ${file.label}`);
      cursor = position + 1; anchorPosition = position;
    }
    let patternLength = 0;
    let first: PatchText | undefined, last: PatchText | undefined, lastReplacement: PatchText | undefined;
    let replacementLength = 0;
    for await (const line of hunk.lines) {
      await work.charge(1);
      if (line.kind !== "+") { patternLength++; first ??= line.text; last = line.text; }
      if (line.kind !== "-") { replacementLength++; lastReplacement = line.text; }
    }
    if (!patternLength) { appends = true; continue; }
    const pattern = { length: patternLength, first, async *[Symbol.asyncIterator]() {
      let offset = 0;
      for await (const line of hunk.lines) {
        await work.charge(1);
        if (line.kind !== "+" && offset++ < this.length) yield line.text;
      }
    } };
    const searchStart = anchorPosition !== undefined && first !== undefined && await matches(old, anchorPosition, first, 3, work) ? anchorPosition : cursor;
    let start = await find(old, pattern, searchStart, hunk.eof, work);
    // Retry once without the empty terminator sentinel, retaining bounded storage.
    if (start < 0 && last !== undefined && await equalText(last, "", 0, work)) {
      pattern.length--;
      if (lastReplacement !== undefined && await equalText(lastReplacement, "", 0, work)) replacementLength--;
      start = await find(old, pattern, searchStart, hunk.eof, work);
    }
    if (start < 0) throw new PatchError(`expected context not found: ${file.label}`);
    if (start < emitted) throw new PatchError("overlapping update hunks");
    if (emitted < start) {
      const first = await old.line(emitted);
      yield { ...await record(old, start - 1), start: first.start };
    }
    let matched = start, replaced = 0;
    for await (const line of hunk.lines) {
      await work.charge(1);
      if (line.kind !== "-" && replaced++ < replacementLength) {
        yield line.kind === " " && matched < start + pattern.length
          ? await record(old, matched) : { start: 0, end: 0, ending, text: line.text };
      }
      if (line.kind !== "+") matched++;
    }
    cursor = emitted = start + pattern.length;
  }
  if (emitted < old.length) {
    const first = await old.line(emitted);
    yield { ...await record(old, old.length - 1), start: first.start };
  }
  // Replay append-only hunks after contextual edits without retaining their metadata.
  if (appends) for await (const hunk of file.hunks) {
    let insertionOnly = true;
    for await (const line of hunk.lines) {
      await work.charge(1);
      if (line.kind !== "+") { insertionOnly = false; break; }
    }
    if (insertionOnly) for await (const line of hunk.lines) {
      await work.charge(1);
      yield { start: 0, end: 0, ending, text: line.text };
    }
  }
}

/** Stream updated lines with their existing or preferred line ending. */
export async function storedContents(file: PatchFile<PatchText>, original: IndexedDocument | undefined, work: Work): Promise<IndexedDocument | undefined> {
  if (file.kind === "delete") return undefined;
  if (file.kind === "update" && !original) throw new PatchError(`missing target: ${file.label}`);
  if (file.kind === "update" && !file.hunks.length) return original;
  if (file.kind === "update") {
    if (original!.binary) throw new PatchError("NUL bytes are unsupported");
    if (!original!.validUtf8) throw new PatchError("invalid UTF-8");
    work.count("maxLines", original!.length);
  }
  let ending = "\n";
  if (original) for (let index = 0; index < original.length; index++) {
    const line = await record(original, index);
    if (line.ending) { ending = line.ending; break; }
  }
  const encoder = new TextEncoder();
  async function* emit(line: Record): ByteSource {
    if (line.text === undefined) {
      for (let position = line.start; position < line.end; position += 16384) {
        const bytes = await original!.data.read(8 + position, Math.min(16384, line.end - position));
        // Internal separators were not charged by the former per-line ranges.
        let contentBytes = 0;
        for (let i = 0; i < bytes.length; i++) {
          const byte = bytes[i]!;
          if (byte !== 10 && byte !== 13) contentBytes++;
        }
        work.step(contentBytes);
        await work.checkpoint();
        yield bytes;
      }
      await work.checkpoint();
    }
    else if (typeof line.text !== "string") yield* line.text.document.range(line.text.start, line.text.end);
    else {
      await work.utf8(line.text, work.limits.maxFileBytes);
      for (let offset = 0; offset < line.text.length;) {
        let end = Math.min(line.text.length, offset + 4096);
        const unit = line.text.charCodeAt(end - 1);
        if (end < line.text.length && unit >= 0xd800 && unit <= 0xdbff) end--;
        yield encoder.encode(line.text.slice(offset, end));
        offset = end;
      }
    }
    yield encoder.encode(line.ending || ending);
  }
  async function* output(): ByteSource {
    for await (const line of records(file, original, work, ending)) yield* emit(line);
  }
  const result = new IndexedDocument(work);
  try {
    let length = 0;
    await result.load((async function* () {
      for await (const chunk of output()) {
        length += chunk.length;
        if (length > work.limits.maxFileBytes) throw new PatchError("maxFileBytes limit exceeded");
        work.count("maxStagedBytes", chunk.length);
        yield chunk;
      }
    })(), "universal");
    return result;
  } catch (error) { await result.close(); throw error; }
}
