import { archiveSettings, documentSession, ResourceLimitError } from "./archive.js";
import { Word97Container } from "./word97-container.js";
import { UnsupportedProfileError } from "./package-xml.js";
import { encodeGeneratedLocation, SelectionError, type Location } from "./location-token.js";
import { publishDocumentBytes, type PublicationContext } from "./publication.js";
import type { TextMutationData, TextReplaceOptions } from "./text-replace.js";

/** Body edits in retained, contiguous UTF-16 Word97 streams. Unknown offset owners fail closed. */
export async function replaceWord97Text(input: Uint8Array, options: TextReplaceOptions, context: PublicationContext): Promise<TextMutationData> {
  const settings = archiveSettings(context);
  const budget = settings.budget.lower(Object.fromEntries((options.limit ?? []).map(item => [item.name, item.value])));
  const reject = (detail: string): never => { throw new UnsupportedProfileError(`Unsupported Word97 replacement: ${detail}.`); };
  if (settings[documentSession]) reject("binary input in an XML document session");
  const supported = new Set(["input", "find", "with", "first", "all", "occurrence", "allowEmpty", "scope", "output", "inPlace", "force", "json", "dryRun", "limit"]);
  if (Object.entries(options).some(([key, value]) => value !== undefined && !supported.has(key)) ||
    options.scope !== undefined && options.scope !== "body") reject("only body literal text is supported");
  for (const text of [options.find, options.with])
    for (const char of text) if (char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) reject("structural text controls");
  budget.check("compressedInput", input.length);
  if (input.length > settings.limits.maxArchiveBytes) throw new ResourceLimitError("Archive byte budget exceeded.");
  budget.charge("retainedBytes", input.length);
  const owned = new Uint8Array(input);
  await budget.checkpoint(owned.length);
  const container = new Word97Container(owned, budget), word = container.streams.get("WordDocument")!;
  const fib = new DataView(word.buffer, word.byteOffset, word.byteLength);
  const u16 = (at: number) => fib.getUint16(at, true), u32 = (at: number) => fib.getUint32(at, true);
  if (u16(0) !== 0xa5ec || ![0xc1, 0xd9, 0x101, 0x10c, 0x112].includes(u16(2)) ||
    u16(10) & 0x8903 || u16(32) !== 14 || u16(62) !== 22 || u32(88) || u32(100) || u32(104)) reject("FIB profile");
  const tableName = u16(10) & 0x200 ? "1Table" : "0Table", table = container.streams.get(tableName);
  if (!table) return reject("missing selected table stream");
  const data = new DataView(table.buffer, table.byteOffset, table.byteLength);
  const pairs = u16(152), first = u32(24), last = u32(28), bodyLength = u32(76);
  if (pairs < 93 || 154 + pairs * 8 > first || first >= last || last > word.length || first % 2 || last % 2 ||
    bodyLength < 1 || bodyLength > (last - first) / 2) reject("text storage");
  const tables = new Map<number, { at: number; length: number }>();
  // These records contain no body CPs or relocated text FCs. Relative story CPs stay unchanged.
  const retained = new Set([0, 1, 3, 5, 11, 15, 31, 32, 36, 37, 47, 51, 73, 74, 91, 112]);
  const cpRecords = new Map([[2, 2], [4, 30], [6, 12], [22, 4], [23, 0], [42, 4], [43, 0], [46, 2], [93, 4]]);
  for (let index = 0; index < pairs; index++) {
    const at = u32(154 + index * 8), length = u32(158 + index * 8);
    if (!length) continue;
    if (at > table.length - length || !retained.has(index) && !cpRecords.has(index) && ![12, 13, 21, 33].includes(index)) reject(`table ${index}`);
    for (const [other, range] of tables) if (at < range.at + range.length && range.at < at + length &&
      !(index === 1 && other === 0 && at === range.at && length === range.length)) reject("overlapping tables");
    tables.set(index, { at, length });
  }
  for (const [startIndex, endIndex] of [[22, 23], [42, 43]] as const) {
    const start = tables.get(startIndex), end = tables.get(endIndex);
    if (!start && !end) continue;
    if (!start || !end || start.length < 4 || (start.length - 4) % 8 || end.length !== (start.length - 4) / 2 + 4)
      return reject("unpaired bookmark boundaries");
    const count = (start.length - 4) / 8;
    for (let index = 0; index < count; index++) {
      const endIndex = data.getUint16(start.at + (count + 1) * 4 + index * 4, true);
      if (endIndex >= count || data.getUint32(start.at + index * 4, true) > data.getUint32(end.at + endIndex * 4, true))
        reject("invalid bookmark range");
    }
  }
  const dop = tables.get(31);
  if (!dop || dop.length < 84 || table[dop.at + 5]! & 0x80 || table[dop.at + 6]! & 0x10 || table[dop.at + 7]! & 0x62) reject("protected or revision-tracking document");
  const clx = tables.get(33);
  if (!clx || clx.length < 21 || table[clx.at] !== 2 || data.getUint32(clx.at + 1, true) !== clx.length - 5 || (clx.length - 9) % 12) return reject("piece table");
  const pieceCount = (clx.length - 9) / 12, positions = clx.at + 5, descriptors = positions + (pieceCount + 1) * 4;
  const total = (last - first) / 2, storyTotal = [76, 80, 84, 92, 96].reduce((sum, at) => sum + u32(at), 0);
  if (total !== storyTotal && total !== storyTotal + 1) reject("story lengths");
  let cp = 0;
  for (let index = 0; index < pieceCount; index++) {
    const start = data.getUint32(positions + index * 4, true), end = data.getUint32(positions + (index + 1) * 4, true);
    if (start !== cp || end <= start || end > total || data.getUint32(descriptors + index * 8 + 2, true) !== first + start * 2 ||
      data.getUint16(descriptors + index * 8 + 6, true)) reject("noncontiguous, compressed or modified text pieces");
    cp = end;
  }
  if (cp !== total) reject("terminal piece boundary");
  let text: string;
  try { text = new TextDecoder("utf-16le", { fatal: true, ignoreBOM: true }).decode(word.subarray(first, last)); }
  catch { return reject("invalid UTF-16 text"); }
  if (text[bodyLength - 1] !== "\r") reject("body terminator");
  const body = text.slice(0, bodyLength), matches: number[] = [];
  for (let offset = 0; offset < body.length;) {
    await budget.checkpoint(body.length - offset);
    const start = body.indexOf(options.find, offset);
    if (start < 0) break;
    budget.check("matches", matches.length + 1); budget.charge("retainedBytes", 16);
    matches.push(start); offset = start + options.find.length;
  }
  const selected = options.first ? matches.slice(0, 1) : options.occurrence === undefined ? matches : matches.slice(options.occurrence - 1, options.occurrence);
  if (!selected.length && !options.allowEmpty) throw new SelectionError("missing-selection");
  const edits = options.find === options.with ? [] : selected;
  const delta = options.with.length - options.find.length;
  const mapCp = (position: number): number => {
    let shift = 0;
    for (const start of edits) {
      budget.charge("work", 1);
      if (position <= start) break;
      if (position < start + options.find.length) reject("edit crosses a retained boundary");
      shift += delta;
    }
    return position + shift;
  };
  const mapFc = (position: number) => {
    if (position < first || position > last || position % 2) return reject("formatting offset outside text");
    return first + mapCp((position - first) / 2) * 2;
  };
  const patchPositions = (view: DataView, at: number, count: number, map: (position: number) => number, maximum: number) => {
    let previous = -1;
    for (let index = 0; index < count; index++) {
      const value = view.getUint32(at + index * 4, true);
      if (value < previous || value > maximum) reject("unordered or out-of-range positions");
      previous = value;
      view.setUint32(at + index * 4, map(value), true);
    }
  };
  let textLimit = word.length;
  for (const [index, recordSize] of cpRecords) {
    const range = tables.get(index);
    if (!range) continue;
    if (range.length < 4 || (range.length - 4) % (4 + recordSize)) reject(`malformed position table ${index}`);
    const count = (range.length - 4) / (4 + recordSize);
    // Section properties live outside text and stay at their original stream offset.
    if (index === 6) for (let item = 0; item < count; item++) {
      const offset = data.getUint32(range.at + (count + 1) * 4 + item * 12 + 2, true);
      if (offset !== 0xffffffff) textLimit = Math.min(textLimit, offset);
      if (offset !== 0xffffffff && (offset < last || offset > word.length - 2 || offset + 2 + u16(offset) > word.length)) reject("section properties");
    }
    patchPositions(data, range.at, count + 1, mapCp, total + 1);
  }
  // Relative footnote, endnote, annotation and header offsets must fit their own story.
  for (const [index, length] of [[3, u32(80)], [5, u32(92)], [11, u32(84)], [47, u32(96)]]) {
    const range = tables.get(index!);
    if (!range) continue;
    if (range.length % 4) reject("relative story positions");
    patchPositions(data, range.at, range.length / 4, value => value, length! + 1);
  }
  const pages = new Set<number>();
  for (const index of [12, 13]) {
    const range = tables.get(index);
    if (!range || range.length < 12 || (range.length - 4) % 8) reject("missing formatting index");
    const count = (range!.length - 4) / 8;
    for (let item = 0; item < count; item++) {
      const page = data.getUint32(range!.at + (count + 1) * 4 + item * 4, true) * 512;
      if (page < last || page > word.length - 512 || pages.has(page)) reject("formatting page");
      pages.add(page); textLimit = Math.min(textLimit, page);
      const runs = word[page + 511]!;
      if (!runs || (runs + 1) * 4 + runs * (index === 12 ? 1 : 13) > 511) reject("formatting runs");
      patchPositions(fib, page, runs + 1, mapFc, last);
    }
    patchPositions(data, range!.at, count + 1, mapFc, last);
  }
  const updatedLast = last + edits.length * delta * 2;
  if (updatedLast > textLimit || updatedLast < first ||
    word.subarray(last, Math.max(last, updatedLast)).some(byte => byte !== 0)) reject("insufficient unused text storage");
  // FKP boundaries were admitted before any source text is moved. All edits remain private.
  let changedText = "", used = 0;
  for (const start of edits) { changedText += text.slice(used, start) + options.with; used = start + options.find.length; }
  changedText += text.slice(used);
  budget.charge("retainedBytes", changedText.length * 4 + input.length * 2);
  await budget.checkpoint(changedText.length);
  word.fill(0, first, Math.max(last, updatedLast));
  for (let index = 0; index < changedText.length; index++) fib.setUint16(first + index * 2, changedText.charCodeAt(index), true);
  patchPositions(data, positions, pieceCount + 1, mapCp, total);
  for (let index = 0; index < pieceCount; index++) {
    const at = descriptors + index * 8 + 2;
    data.setUint32(at, mapFc(data.getUint32(at, true)), true);
  }
  fib.setUint32(76, mapCp(bodyLength), true);
  fib.setUint32(28, updatedLast, true);
  const bytes = edits.length ? container.replace(new Map([["WordDocument", word], [tableName, table]])) : owned;
  budget.charge("work", input.length);
  const sourceSha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", owned))].map(value => value.toString(16).padStart(2, "0")).join("");
  const findScalars = [...options.find].length, replacementScalars = [...options.with].length;
  const location = (start: number, generation: number): Location => {
    const value = { version: 1 as const, sourceSha256, generation, part: "/WordDocument", story: "body", path: [],
      range: { start, end: start + (generation ? replacementScalars : findScalars) } };
    return { kind: "story", value, token: encodeGeneratedLocation(value), positions: {} };
  };
  budget.charge("retainedBytes", edits.length * 2048);
  let previousCp = 0, scalarStart = 0;
  const changes = edits.map((start, index) => {
    scalarStart += [...text.slice(previousCp, start)].length; previousCp = start;
    return { kind: "replace" as const, before: location(scalarStart, 0), after: location(scalarStart + index * (replacementScalars - findScalars), 1) };
  });
  budget.check("serializedOutput", bytes.length);
  budget.check("serializedOutput", new TextEncoder().encode(JSON.stringify({ version: 1, operation: "text.replace", ok: true,
    data: { changed: edits.length > 0, changes, dryRun: options.dryRun ?? false, output: { path: options.output ?? options.input?.path ?? null, bytes: bytes.length, sha256: sourceSha256 } },
    affected: changes.length, locations: changes.map(change => change.after), warnings: [], errors: [] }) + "\n").length);
  const publication = { ...(options.input ? { input: options.input } : {}),
    ...(options.output === undefined ? {} : { output: options.output }), ...(options.inPlace === undefined ? {} : { inPlace: options.inPlace }),
    ...(options.force === undefined ? {} : { force: options.force }), ...(options.json === undefined ? {} : { json: options.json }),
    ...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }) };
  const result = await publishDocumentBytes(bytes, publication, { ...context, budget });
  return { changed: edits.length > 0, changes, dryRun: options.dryRun ?? false, output: result.published.length ? {
    path: result.published[0]!.path, bytes: result.published[0]!.bytes, sha256: result.archiveSha256! } : null };
}
