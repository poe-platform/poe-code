import { gitHeader, type GitHeader } from "./git-header.js";
import { unifiedHeader, validateSection } from "./hunk-section.js";
import { decodeHeaderPath,isEpochHeader } from "./patch-path.js";
import { Budget,ToolError,integer } from "safe-bash-diff-engine/shared";
import { byteLength } from "safe-bash-io-engine/byte-encoding";
import { materializeText, textSize, type PatchText } from "./patch-text.js";

export interface PatchLine { readonly kind: " " | "+" | "-"; text: string }
export interface ParsedPatchLine { readonly kind: PatchLine["kind"]; readonly text: PatchText }
export interface Hunk<Lines = PatchLine[], Section = string> {
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newStart: number;
  readonly newCount: number;
  readonly lines: Lines;
  readonly section?: Section;
}
export interface FilePatch<Lines = PatchLine[], Hunks = Hunk<Lines>[]> {
  readonly oldPath: string; readonly newPath: string;
  readonly git?: GitHeader;
  readonly oldEpoch: boolean; readonly newEpoch: boolean; readonly hunks: Hunks;
  readonly oldHeader?: string; readonly newHeader?: string;
  readonly indexPath?: string;
  readonly prerequisite?: string;
  readonly unlocated?: boolean;
  readonly format?: "unified" | "normal" | "context" | "ed";
}

function header(line: string, prefix: string): string {
  if (!line.startsWith(prefix)) throw new ToolError(`expected ${prefix.trim()} file header`);
  const path = decodeHeaderPath(line.slice(prefix.length));
  if (!path || /[\0\r\n]/u.test(path)) throw new ToolError("unsupported or empty patch filename");
  return path;
}

export function startIndex(start: number, count: number): number { return count === 0 ? start : start - 1; }

export interface PatchInput {
  readonly length: number;
  read(index: number, prefix?: number): Promise<string | undefined>;
  matches?(index: number, text: string): Promise<boolean>;
  body?(index: number, skip: number, incomplete: boolean, payload?: boolean): Promise<PatchText>;
}
export interface UnifiedCursor { readonly lines: readonly string[]; index: number }
export interface IndexedUnifiedCursor { readonly input: PatchInput; index: number }

export async function parseUnified(text: string | PatchInput, budget: Budget): Promise<FilePatch[]> {
  if (typeof text !== "string") {
    budget.countLines(text.length);
    return parseUnifiedReader({ input: text, index: 0 }, budget, false, bufferedLines);
  }
  if (text && !text.endsWith("\n")) throw new ToolError("patch is truncated: missing final LF");
  const lines = (await budget.split(text)).map(line => line.slice(0, -1));
  return parseUnifiedReader({ input: { length: lines.length, async read(index) { return lines[index]; } }, index: 0 }, budget, false, bufferedLines);
}

export async function parseUnifiedSection(cursor: IndexedUnifiedCursor | UnifiedCursor, budget: Budget): Promise<FilePatch[]> {
  if ("input" in cursor) return parseUnifiedReader(cursor, budget, true, bufferedLines);
  const indexed: IndexedUnifiedCursor = { index: cursor.index,
    input: { length: cursor.lines.length, async read(index) { return cursor.lines[index]; } } };
  const patches = await parseUnifiedReader(indexed, budget, true, bufferedLines);
  cursor.index = indexed.index;
  return patches;
}

export interface HunkLineBuilder<Lines> { readonly lines: Lines; append(line: ParsedPatchLine): void | Promise<void> }

export function bufferedLines(): HunkLineBuilder<PatchLine[]> {
  const lines: PatchLine[] = [];
  return { lines, async append(line) { lines.push({ kind: line.kind, text: await materializeText(line.text) }); } };
}

export interface HunkBuilder<Lines, Hunks> { readonly hunks: Hunks; append(hunk: Hunk<Lines, PatchText>): void | Promise<void> }

export function bufferedHunks<Lines>(): HunkBuilder<Lines, Hunk<Lines>[]> {
  const hunks: Hunk<Lines>[] = [];
  return { hunks, async append(hunk) { hunks.push({ ...hunk, section: await materializeText(hunk.section ?? "") }); } };
}

export function parseUnifiedReader<Lines>(cursor: IndexedUnifiedCursor, budget: Budget, single: boolean,
  createLines: () => HunkLineBuilder<Lines>): Promise<FilePatch<Lines>[]>;
export function parseUnifiedReader<Lines, Hunks extends { readonly length: number }>(cursor: IndexedUnifiedCursor, budget: Budget, single: boolean,
  createLines: () => HunkLineBuilder<Lines>, createHunks: () => HunkBuilder<Lines, Hunks>): Promise<FilePatch<Lines, Hunks>[]>;
export async function parseUnifiedReader<Lines, Hunks extends { readonly length: number }>(cursor: IndexedUnifiedCursor, budget: Budget, single: boolean,
  createLines: () => HunkLineBuilder<Lines>,
  createHunks: () => HunkBuilder<Lines, Hunks | Hunk<Lines>[]> = bufferedHunks): Promise<FilePatch<Lines, Hunks | Hunk<Lines>[]>[]> {
  const physical = cursor.input;
  const patches: FilePatch<Lines, Hunks | Hunk<Lines>[]>[] = [];
  let index = cursor.index;
  let pendingMetadata = false;
  while (index < physical.length) {
    budget.step();
    { const c = budget.checkpoint(); if (c) await c; }
    let line = (await physical.read(index))!;
    let git: GitHeader | undefined;
    if (line.startsWith("diff --git ")) {
      const metadata = { input: physical, index };
      git = await gitHeader(metadata, budget);
      index = metadata.index;
      line = (await physical.read(index)) ?? "";
      if (!line.startsWith("--- ")) {
        if (git.oldMode === undefined && git.newMode === undefined && !git.operation) throw new ToolError("metadata without a file patch");
        budget.file();
        patches.push({ oldPath: git.oldPath, newPath: git.newPath, oldEpoch: false, newEpoch: false, git, hunks: createHunks().hunks });
        pendingMetadata = false;
        if (single) break;
        continue;
      }
    }
    if (line === "") { index++; continue; }
    if (/^diff (?:--git |-[^ ]+ )/u.test(line) || /^index [0-9a-f]+\.\.[0-9a-f]+(?: 100(?:644|755))?$/u.test(line)
      || /^(?:new file|deleted file) mode 100(?:644|755)$/u.test(line)) {
      pendingMetadata = true;
      index++;
      continue;
    }
    const oldPath = header(line, "--- ");
    const oldHeader = line.slice(4);
    const oldEpoch = isEpochHeader(line);
    const newPath = header((await physical.read(++index)) ?? "", "+++ ");
    const newHeader = (await physical.read(index))!.slice(4);
    const newEpoch = isEpochHeader((await physical.read(index))!);
    index++;
    budget.file();
    const hunkBuilder = createHunks();
    const hunks = hunkBuilder.hunks;
    let oldEnded = false;
    let newEnded = false;
    while (index < physical.length && (await physical.read(index, 2))!.startsWith("@@")) {
      budget.hunk();
      const { header: hunkHeader, section, invalidCoordinate } = await unifiedHeader(physical, index++, budget);
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@$/u.exec(hunkHeader);
      if (!match) throw new ToolError("malformed unified hunk header");
      await validateSection(section, budget, "malformed unified hunk header");
      if (invalidCoordinate !== undefined) throw new ToolError(invalidCoordinate);
      const oldStart = integer(match[1]!, "old start");
      const oldCount = integer(match[2] ?? "1", "old count");
      const newStart = integer(match[3]!, "new start");
      const newCount = integer(match[4] ?? "1", "new count");
      for (const value of [oldStart, oldCount, newStart, newCount]) {
        if (value > budget.limits.maxLines) throw new ToolError("hunk coordinate exceeds line limit");
      }
      if ((oldCount > 0 && oldStart === 0) || (newCount > 0 && newStart === 0) || (!oldCount && !newCount)) throw new ToolError("invalid zero hunk range");
      if ((oldEnded && oldCount) || (newEnded && newCount)) throw new ToolError("hunk follows an incomplete final line");
      let oldRead = 0;
      let newRead = 0;
      const bodyLines = createLines();
      let changed = false;
      while (oldRead < oldCount || newRead < newCount) {
        budget.step();
        { const c = budget.checkpoint(); if (c) await c; }
        const bodyIndex = index++;
        const body = await physical.read(bodyIndex, physical.body ? 1 : undefined);
        // GNU patch fills equal missing ranges at EOF with blank context;
        // the normal matcher then decides whether the fuzz allowance suffices.
        if (body === undefined && oldCount - oldRead === newCount - newRead && !oldEnded && !newEnded) {
          index = physical.length;
          oldRead++;
          newRead++;
          await bodyLines.append({ kind: " ", text: "\n" });
          continue;
        }
        const kind = body === "" ? " " : body?.[0];
        if (body === undefined || (kind !== " " && kind !== "+" && kind !== "-")) throw new ToolError("truncated or malformed hunk body");
        if ((kind !== "+" && oldEnded) || (kind !== "-" && newEnded)) throw new ToolError("content follows an incomplete final line");
        if (kind !== "+") oldRead++;
        if (kind !== "-") newRead++;
        if (oldRead > oldCount || newRead > newCount) throw new ToolError("hunk line counts do not match header");
        const incomplete = physical.matches ? await physical.matches(index, "\\ No newline at end of file")
          : (await physical.read(index)) === "\\ No newline at end of file";
        const text = physical.body ? await physical.body(bodyIndex, 1, incomplete, true) : `${body.slice(1)}${incomplete ? "" : "\n"}`;
        const entry: ParsedPatchLine = { kind, text };
        changed ||= kind !== " ";
        if (incomplete) {
          if (textSize(text) === 0) throw new ToolError("empty incomplete line is not a valid text line");
          index++;
          if (kind !== "+") oldEnded = true;
          if (kind !== "-") newEnded = true;
        }
        await bodyLines.append(entry);
      }
      if (!changed) throw new ToolError("hunk has no changes");
      await hunkBuilder.append({ oldStart, oldCount, newStart, newCount, lines: bodyLines.lines, section });
    }
    if (!hunks.length) throw new ToolError("file patch has no hunks");
    if (git && (git.oldPath !== oldPath || git.newPath !== newPath)) throw new ToolError("inconsistent Git file headers");
    patches.push({ oldPath, newPath, oldEpoch, newEpoch, oldHeader, newHeader, hunks, ...(git ? { git } : {}) });
    pendingMetadata = false;
    if (single) break;
  }
  if (pendingMetadata) throw new ToolError("metadata without a file patch");
  cursor.index = index;
  return patches;
}

export function reversePatch(patch: FilePatch): FilePatch {
  return {
    ...patch,
    ...(patch.git ? { git: { ...patch.git, oldMode: patch.git.newMode, newMode: patch.git.oldMode } } : {}),
    oldPath: patch.newPath, newPath: patch.oldPath,
    oldEpoch: patch.newEpoch, newEpoch: patch.oldEpoch,
    hunks: patch.hunks.map(hunk => ({
      ...hunk,
      oldStart: hunk.newStart, oldCount: hunk.newCount, newStart: hunk.oldStart, newCount: hunk.oldCount,
      lines: hunk.lines.map(line => ({ kind: line.kind === "+" ? "-" : line.kind === "-" ? "+" : " ", text: line.text })),
    })),
  };
}

export interface HunkOutcome<Lines = PatchLine[], Section = string> {
  readonly hunk: Hunk<Lines, Section>; readonly index: number; readonly failed: boolean;
  readonly mergeRange?: readonly [number, number];
  readonly alreadyApplied?: boolean;
  readonly misordered: boolean;
  readonly line: number; readonly outputOffset: number; readonly offset: number; readonly fuzz: number;
}

export interface HunkApplication<Lines = PatchLine[]> {
  readonly ifdef?: string;
  readonly merge?: "merge" | "diff3";
  readonly partial?: boolean;
  readonly rejectAll?: boolean;
  readonly outcomes?: HunkOutcome<Lines>[];
}

export async function applyHunks(original: string, patch: FilePatch, fuzz: number, budget: Budget, ignoreWhitespace = false, application: HunkApplication = {}): Promise<string> {
  const source = await budget.split(original);
  const result: string[] = [];
  let resultBytes = 0;
  const append = (line: string) => {
    resultBytes += byteLength(line);
    if (resultBytes > budget.limits.maxOutputBytes) throw new ToolError("output byte limit exceeded");
    result.push(line);
  };
  let cursor = 0;
  let offset = 0;
  let outputOffset = 0;
  for (const [hunkIndex, hunk] of patch.hunks.entries()) {
    budget.step();
    const oldLines = hunk.lines.filter(line => line.kind !== "+");
    let leading = 0;
    let trailing = 0;
    while (leading < hunk.lines.length && hunk.lines[leading]!.kind === " ") leading++;
    while (trailing < hunk.lines.length - leading && hunk.lines[hunk.lines.length - trailing - 1]!.kind === " ") trailing++;
    const expected = startIndex(hunk.oldStart, hunk.oldCount) + offset;
    let found = -1;
    let misordered = false;
    let usedFuzz = 0;
    const context = Math.max(leading, trailing);
    const matches = async (position: number, prefixFuzz: number, suffixFuzz: number) => {
      budget.step();
      { const c = budget.checkpoint(); if (c) await c; }
      if (position < 0 || position > source.length - hunk.oldCount + suffixFuzz) return false;
      for (let lineIndex = 0; lineIndex < oldLines.length; lineIndex++) {
        if (lineIndex < prefixFuzz || lineIndex >= oldLines.length - suffixFuzz) continue;
        const actual = source[position + lineIndex];
        if (actual === undefined) return false;
        const expectedLine = oldLines[lineIndex]!.text;
        if (ignoreWhitespace) budget.step(actual.length + expectedLine.length);
        const loose = (line: string) => line.replace(/[ \t]+/gu, " ").replace(/ ?\n?$/u, "");
        if (!budget.equal(ignoreWhitespace ? loose(actual) : actual,
          ignoreWhitespace ? loose(expectedLine) : expectedLine)) return false;
        { const c = budget.checkpoint(); if (c) await c; }
      }
      if (position < cursor) misordered = true;
      return true;
    };
    let matchedPrefixFuzz = 0;
    let matchedSuffixFuzz = 0;
    for (let tolerance = 0; tolerance <= Math.min(fuzz, context); tolerance++) {
      if (application.rejectAll) break;
      usedFuzz = tolerance;
      const prefixFuzz = tolerance + leading - context;
      const suffixFuzz = tolerance + trailing - context;
      if (prefixFuzz < 0 && hunk.oldStart <= 1) {
        if (await matches(0, 0, suffixFuzz)) { found = 0; matchedPrefixFuzz = 0; matchedSuffixFuzz = suffixFuzz; }
        if (found >= 0) break;
        continue;
      }
      if (suffixFuzz < 0) {
        const end = source.length - hunk.oldCount;
        if (await matches(end, Math.max(0, prefixFuzz), 0)) { found = end; matchedPrefixFuzz = Math.max(0, prefixFuzz); matchedSuffixFuzz = 0; }
        if (found >= 0) break;
        continue;
      }
      const retained = oldLines.length - Math.max(0, prefixFuzz) - suffixFuzz;
      if (retained === 0) {
        const position = hunk.oldCount === 0 ? Math.min(expected, source.length) : expected;
        if (await matches(position, Math.max(0, prefixFuzz), suffixFuzz)) { found = position; matchedPrefixFuzz = Math.max(0, prefixFuzz); matchedSuffixFuzz = suffixFuzz; break; }
        continue;
      }
      const maximum = source.length - hunk.oldCount + suffixFuzz;
      const positiveLimit = maximum - expected;
      const negativeLimit = Math.min(expected - cursor, expected);
      const distanceLimit = Math.max(positiveLimit, negativeLimit);
      const firstDistance = positiveLimit < 0 ? -positiveLimit : negativeLimit < 0 ? negativeLimit : 0;
      for (let distance = firstDistance; distance <= distanceLimit; distance++) {
        if (distance <= positiveLimit && await matches(expected + distance, Math.max(0, prefixFuzz), suffixFuzz)) { found = expected + distance; matchedPrefixFuzz = Math.max(0, prefixFuzz); matchedSuffixFuzz = suffixFuzz; break; }
        if (distance <= negativeLimit && await matches(expected - distance, Math.max(0, prefixFuzz), suffixFuzz)) { found = expected - distance; matchedPrefixFuzz = Math.max(0, prefixFuzz); matchedSuffixFuzz = suffixFuzz; break; }
      }
      if (found >= 0) break;
    }
    let mergeRange: readonly [number, number] | undefined;
    if (found < 0 && application.merge && !misordered) {
      const position = Math.max(cursor, Math.min(source.length, expected));
      let independent = position + hunk.oldCount <= source.length;
      let anchored = false, localIndex = position;
      // Keep local context edits when the incoming removals still match the base.
      for (let index = 0; independent && index < hunk.lines.length; index++) {
        const line = hunk.lines[index]!;
        if (line.kind !== "+") {
          const unchanged = budget.equal(source[localIndex++]!, line.text);
          anchored ||= unchanged;
          if (line.kind === "-" && !unchanged) independent = false;
        }
        budget.step(); const pause = budget.checkpoint(); if (pause) await pause;
      }
      if (independent && anchored) {
        found = position;
        mergeRange = [position + outputOffset + leading + 1, position + outputOffset + hunk.newCount - trailing];
      }
    }
    const matched = found;
    if (matched >= 0) offset = matched - startIndex(hunk.oldStart, hunk.oldCount);
    if (misordered) found = -1;
    application.outcomes?.push({ hunk, index: hunkIndex + 1, failed: found < 0, misordered: found < 0 && misordered,
      line: (matched < 0 ? startIndex(hunk.oldStart, hunk.oldCount) : matched) + 1 + outputOffset,
      outputOffset, offset: matched - startIndex(hunk.oldStart, hunk.oldCount), fuzz: usedFuzz,
      ...(mergeRange === undefined ? {} : { mergeRange }) });
    if (found < 0 && application.merge && !misordered) {
      const position = Math.max(cursor, Math.min(source.length, expected));
      while (cursor < position) append(source[cursor++]!);
      let local = source.slice(cursor, cursor + hunk.oldCount);
      // Without an original anchor GNU inserts the conflict before local text.
      if (!oldLines.some((line, index) => budget.equal(line.text, local[index] ?? ""))) local = [];
      const incoming = hunk.lines.filter(line => line.kind !== "-").map(line => line.text);
      const base = oldLines.map(line => line.text);
      let prefix = 0;
      let suffix = 0;
      while (prefix < Math.min(local.length, incoming.length, base.length)
        && local[prefix] === incoming[prefix] && local[prefix] === base[prefix]) prefix++;
      while (suffix < Math.min(local.length, incoming.length, base.length) - prefix
        && local[local.length - suffix - 1] === incoming[incoming.length - suffix - 1]
        && local[local.length - suffix - 1] === base[base.length - suffix - 1]) suffix++;
      budget.step(local.join("").length + incoming.join("").length + base.join("").length);
      { const c = budget.checkpoint(); if (c) await c; }
      for (const line of local.slice(0, prefix)) append(line);
      const mergeStart = result.length + 1;
      // An already applied hunk is a clean merge, not a reversal.
      if (local.join("") === incoming.join("")) {
        const last = application.outcomes?.pop();
        if (last) application.outcomes!.push({ ...last, failed: false, fuzz: 0, offset: position - startIndex(hunk.oldStart, hunk.oldCount),
          alreadyApplied: true, mergeRange: [mergeStart, mergeStart + local.length - prefix - suffix - 1] });
        for (const line of local.slice(prefix, local.length - suffix)) append(line);
      } else {
        append("<<<<<<<\n");
        for (const line of local.slice(prefix, local.length - suffix)) append(line);
        if (application.merge === "diff3") {
          append("|||||||\n");
          for (const line of base.slice(prefix, base.length - suffix)) append(line);
        }
        append("=======\n");
        for (const line of incoming.slice(prefix, incoming.length - suffix)) append(line);
        append(">>>>>>>\n");
        const last = application.outcomes?.pop();
        if (last) application.outcomes!.push({ ...last, mergeRange: [mergeStart, result.length] });
      }
      for (const line of local.slice(local.length - suffix)) append(line);
      cursor += local.length;
      outputOffset = result.length - cursor;
      continue;
    }
    if (found < 0) {
      if (application.partial) continue;
      throw new ToolError(`hunk ${hunkIndex + 1} does not match ${patch.oldPath}`, 1);
    }
    while (cursor < found + matchedPrefixFuzz) append(source[cursor++]!);
    let removed: string[] = [];
    let added: string[] = [];
    const flush = () => {
      if (!removed.length && !added.length) return;
      if (application.ifdef) {
        append(`#${removed.length ? "ifndef" : "ifdef"} ${application.ifdef}\n`);
        for (const text of removed) append(text);
        if (removed.length && added.length) append("#else\n");
        for (const text of added) append(text);
        append("#endif\n");
      } else for (const text of added) append(text);
      removed = []; added = [];
    };
    for (const line of hunk.lines.slice(matchedPrefixFuzz, hunk.lines.length - matchedSuffixFuzz)) {
      if (line.kind === "+") added.push(line.text);
      else if (line.kind === " ") { flush(); if (cursor < source.length) append(source[cursor++]!); }
      else { removed.push(source[cursor] ?? line.text); cursor++; }
    }
    flush();
    outputOffset = result.length - cursor;
  }
  while (cursor < source.length) append(source[cursor++]!);
  for (let index = 0; index < result.length - 1; index++) {
    budget.step();
    if (!result[index]!.endsWith("\n")) {
      // An incomplete patch record only stays unterminated at the target EOF.
      if (++resultBytes > budget.limits.maxOutputBytes) throw new ToolError("output byte limit exceeded");
      result[index] += "\n";
    }
    { const c = budget.checkpoint(); if (c) await c; }
  }
  const text = result.join("");
  budget.output(text);
  return text;
}
