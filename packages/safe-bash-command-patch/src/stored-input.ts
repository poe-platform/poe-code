import type { IndexedDocument } from "safe-bash-diff-engine/document";
import { Budget, ToolError } from "safe-bash-diff-engine/shared";
import type { PatchInput } from "./unified.js";
import type { PatchText } from "./patch-text.js";

/** Locate the logical line without copying its payload. Tabs use eight-column stops. */
async function transportPrefix(document: IndexedDocument, line: { start: number; end: number },
  maxIndent: number, maxNesting: number): Promise<{ start: number; indent: number; nesting: number }> {
  let start = line.start, indent = 0, nesting = 0, whitespace = true, dash = false;
  if (!maxIndent && !maxNesting) return { start, indent, nesting };
  for await (const block of document.range(line.start, line.end)) for (const byte of block) {
    if (whitespace && indent < maxIndent) {
      if (byte === 32 || byte === 88) { indent++; start++; continue; }
      if (byte === 9) { indent += 8 - indent % 8; start++; continue; }
    }
    whitespace = false;
    if (nesting >= maxNesting) return { start, indent, nesting };
    if (dash) {
      if (byte !== 32) return { start: start - 1, indent, nesting };
      start++; nesting++; dash = false;
    } else {
      if (byte !== 45) return { start, indent, nesting };
      start++; dash = true;
    }
  }
  return { start: dash ? start - 1 : start, indent, nesting };
}

/** Replay physical patch lines without retaining a second payload or line array. */
export class StoredPatchInput implements PatchInput {
  private cachedIndex = -1;
  private cachedLine = "";
  constructor(readonly document: IndexedDocument, readonly crlf = false,
    readonly start = 0, readonly length = document.length - start, readonly binary = false,
    readonly indent = 0, readonly nesting = 0) {}

  private async line(index: number): Promise<{ start: number; end: number }> {
    const line = await this.document.line(this.start + index);
    const { start } = await transportPrefix(this.document, line, this.indent, this.nesting);
    return { start, end: line.end };
  }

  async read(index: number, prefix?: number): Promise<string | undefined> {
    if (index < 0 || index >= this.length) return undefined;
    if (index === this.cachedIndex) return prefix === undefined ? this.cachedLine : this.cachedLine.slice(0, prefix);
    const line = await this.line(index);
    if (prefix !== undefined) {
      const size = Math.min(prefix, line.end - line.start - (this.crlf ? 2 : 1));
      return new TextDecoder("utf-8", { ignoreBOM: true }).decode(await this.document.data.read(8 + line.start, size));
    }
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    let text = "";
    for await (const block of this.document.range(line.start, line.end - (this.crlf ? 2 : 1))) text += decoder.decode(block, { stream: true });
    text += decoder.decode();
    this.cachedIndex = index; this.cachedLine = text;
    return text;
  }

  async matches(index: number, text: string): Promise<boolean> {
    if (index < 0 || index >= this.length) return false;
    const line = await this.line(index), bytes = new TextEncoder().encode(text);
    if (line.end - line.start - (this.crlf ? 2 : 1) !== bytes.length) return false;
    let at = 0;
    for await (const block of this.document.range(line.start, line.end - (this.crlf ? 2 : 1)))
      for (const byte of block) if (byte !== bytes[at++]) return false;
    return true;
  }

  async body(index: number, skip: number, incomplete: boolean, payload = false): Promise<PatchText> {
    const line = await this.line(index), document = this.document;
    const end = line.end - (this.crlf && !(this.binary && payload) ? 2 : 1), start = Math.min(line.start + skip, end);
    return { size: end - start + (incomplete ? 0 : 1), terminated: !incomplete, bytes: {
      async *[Symbol.asyncIterator]() {
        yield* document.range(start, end);
        if (!incomplete) yield new Uint8Array([10]);
      },
    } };
  }

  async signature(index: number): Promise<boolean> {
    const line = await this.line(index);
    if (line.end - line.start !== (this.crlf ? 5 : 4)) return false;
    const bytes = await this.document.data.read(8 + line.start, 3);
    return bytes[0] === 45 && bytes[1] === 45 && bytes[2] === 32;
  }

  /** Recognize the unbounded numeric prefix used by mail patch admission. */
  async normalCommand(index: number): Promise<boolean> {
    const line = await this.line(index);
    let state: "start" | "first" | "comma" | "second" | "operation" = "start";
    for await (const block of this.document.range(line.start, line.end)) for (const byte of block) {
      const digit = byte >= 48 && byte <= 57;
      if (state === "operation") return digit;
      if (state === "start" || state === "comma") {
        if (!digit) return false;
        state = state === "start" ? "first" : "second";
      } else if (!digit) {
        if (state === "first" && byte === 44) state = "comma";
        else if (byte === 97 || byte === 99 || byte === 100) state = "operation";
        else return false;
      }
    }
    return false;
  }
}

export async function unwrapStoredPatch(document: IndexedDocument, budget: Budget, binary = false): Promise<StoredPatchInput> {
  if (document.size && (await document.data.read(8 + document.size - 1, 1))[0] !== 10) throw new ToolError("patch is truncated: missing final LF");
  let crlf = document.length > 0;
  for (let index = 0; index < document.length; index++) {
    const line = await document.line(index);
    budget.step(line.end - line.start);
    const pause = budget.checkpoint(); if (pause) await pause;
    if (line.end - line.start < 2 || (await document.data.read(8 + line.end - 2, 1))[0] !== 13) { crlf = false; break; }
    if (index + 1 > budget.limits.maxLines) throw new ToolError("transport line limit exceeded");
  }
  let indent = 0, nesting = 0;
  // Detect wrapping from a file header or normal/ed command, never from body text.
  for (let index = 0; index < document.length; index++) {
    const line = await document.line(index);
    const prefix = await transportPrefix(document, line, Infinity, Infinity);
    budget.step(1 + prefix.start - line.start);
    const pause = budget.checkpoint(); if (pause) await pause;
    if (index + 1 > budget.limits.maxLines) throw new ToolError("transport line limit exceeded");
    const head = new TextDecoder().decode(await document.data.read(8 + prefix.start, Math.min(128, line.end - prefix.start)));
    if (head.startsWith("--- ") || /^\d+(?:,\d+)?[acd]/u.test(head)) {
      indent = prefix.indent; nesting = prefix.nesting;
      break;
    }
    // A hunk without a header is malformed; do not search its payload for headers.
    if (head.startsWith("@@") || head.startsWith("***************")) break;
  }
  const input = new StoredPatchInput(document, crlf, 0, document.length, binary, indent, nesting);
  let start = 0;
  if (/^(?:From [0-9a-f]{40,64} |(?:From|Date|Subject|To|Cc|MIME-Version|Content-Type):)/u.test(await input.read(0, 128) ?? "")) {
    while (start < input.length) {
      budget.step(); const pause = budget.checkpoint(); if (pause) await pause;
      const line = (await input.read(start, 128))!;
      if (line.startsWith("Prereq:") || /^(?:--- |\*\*\* |diff )/u.test(line) || /^\d/u.test(line) && await input.normalCommand(start)) break;
      if (/^(?:old mode |new mode |new file mode |deleted file mode |rename |copy |similarity index |dissimilarity index |GIT binary patch|Binary files |index |@@|[+\\])/u.test(line)) throw new ToolError("unsupported or malformed mail patch metadata");
      if (++start > budget.limits.maxLines) throw new ToolError("mail preamble limit exceeded");
    }
    if (start === input.length) throw new ToolError("mail preamble without patch");
  }
  let end = input.length;
  // The original signature delimiter includes its preceding LF: a first-line
  // '-- ' is body text, while a later one begins the trailer.
  for (let index = start + 1; index < input.length; index++) {
    budget.step(); const pause = budget.checkpoint(); if (pause) await pause;
    if (!await input.signature(index)) continue;
    end = index;
    if (input.length - index > budget.limits.maxLines) throw new ToolError("mail signature limit exceeded");
    for (index++; index < input.length; index++) {
      budget.step(); const pause = budget.checkpoint(); if (pause) await pause;
      const line = (await input.read(index, 128))!;
      if (/^(?:diff |---|\+\+\+|\*\*\*|@@|index |old mode |new mode |new file mode |deleted file mode |rename |copy |similarity index |dissimilarity index |GIT binary patch|Binary files |[+\\])/u.test(line)
        || /^\d/u.test(line) && await input.normalCommand(index)) throw new ToolError("patch data after mail signature");
    }
  }
  return new StoredPatchInput(document, crlf, start, end - start, binary, indent, nesting);
}
