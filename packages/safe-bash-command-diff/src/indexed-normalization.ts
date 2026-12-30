import { portableWidth } from "safe-bash-command-fold";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { readBytes, type ByteSource } from "safe-bash-contracts";
import { IndexedDocument } from "safe-bash-diff-engine/document";
import { decodeBytes, encodeBytes } from "safe-bash-io-engine/byte-encoding";
import type { DiffFlags } from "./diff-options.js";

/** Hold only a pending CR across block boundaries. Lone CRs remain byte text. */
export async function* stripTrailingCr(source: ByteSource, signal: AbortSignal): ByteSource {
  const output = new Uint8Array(16384);
  let used = 0, pending = false;
  for await (const bytes of readBytes(source, signal)) {
    for (const byte of bytes) {
      if (pending && byte !== 10) {
        output[used++] = 13;
        if (used === output.length) { yield output.slice(); used = 0; }
      }
      pending = byte === 13;
      if (!pending) {
        output[used++] = byte;
        if (used === output.length) { yield output.slice(); used = 0; }
      }
    }
  }
  if (pending) output[used++] = 13;
  if (used) yield output.slice(0, used);
}

/** Decode bounded ranges with the pair's byte-text fallback, never a whole line. */
export async function* documentText(document: IndexedDocument, start: number, end: number, utf8: boolean): AsyncGenerator<string> {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for await (const bytes of document.range(start, end)) {
    yield utf8 ? decoder.decode(bytes, { stream: true }) : decodeBytes(bytes, "latin1");
  }
  if (utf8) { const tail = decoder.decode(); if (tail) yield tail; }
}

export async function* expandedSource(document: IndexedDocument, start: number, end: number, utf8: boolean, prefix: string, tabsize = 8, cLocale = false): ByteSource {
  let column = 0, pending = "";
  let afterCr = false;
  for await (const text of documentText(document, start, end, utf8)) {
    for (const character of text) {
      if (afterCr && character !== "\n") pending += prefix;
      afterCr = character === "\r";
      if (character === "\t") {
        const count = tabsize - column % tabsize;
        for (let offset = 0; offset < count; offset += 4096) {
          pending += " ".repeat(Math.min(4096, count - offset));
          yield encodeBytes(pending, utf8 ? "utf8" : "latin1");
          pending = "";
        }
        column += count;
      }
      else {
        pending += character;
        if (character === "\r") column = 0;
        else if (character === "\b") column = Math.max(0, column - 1);
        else if (character !== "\0" && character !== "\u0007" && character !== "\f" && character !== "\v") column += (cLocale && character >= "\u0080" ? 0 : character < "\u00a0" || character === "\u00ad" ? 1 : portableWidth(character.codePointAt(0)!));
      }
      if (pending.length >= 4096) { yield encodeBytes(pending, utf8 ? "utf8" : "latin1"); pending = ""; }
    }
  }
  if (pending) yield encodeBytes(pending, utf8 ? "utf8" : "latin1");
}

/** Stage only when trailing whitespace must be discarded; otherwise emit bounded chunks directly. */
export async function* comparisonSource(document: IndexedDocument, options: DiffFlags, utf8: boolean): ByteSource {
  const storage = options.ignoreTrailing || options.whitespace !== "exact" ? new PagedStorage(document.budget.context) : undefined;
  if (storage) document.budget.context.registerCleanup?.(() => storage.close());
  const encoder = new TextEncoder();
  let position = 0;
  try {
    for (let index = 0; index < document.length; index++) {
      const bounds = await document.line(index);
      const terminated = (await document.data.read(8 + bounds.end - 1, 1))[0] === 10;
      const start = position;
      let lastNonWhitespace = start, pending = "", pendingBytes = 0, column = 0, previousWhitespace = false;
      const flush = async () => {
        if (!pending) return;
        const bytes = encoder.encode(pending);
        if (storage) await storage.append(bytes);
        position += bytes.length;
        pending = ""; pendingBytes = 0;
        if (!storage) return bytes;
      };
      for await (const text of documentText(document, bounds.start, bounds.end - Number(terminated), utf8)) {
        for (const character of text) {
          let count = 1;
          let expanded = character;
          if (options.ignoreTabs) {
            if (character === "\t") { const tabsize = options.tabsize ?? 8; count = tabsize - column % tabsize; expanded = " "; column += count; }
            else if (character === "\r") column = 0;
            else if (character === "\b") column = Math.max(0, column - 1);
            else if (character !== "\0" && character !== "\u0007" && character !== "\f" && character !== "\v") column += (options.cLocale && character >= "\u0080" ? 0 : character < "\u00a0" || character === "\u00ad" ? 1 : portableWidth(character.codePointAt(0)!));
          }
          for (let offset = 0; offset < count; offset++) {
            let value = expanded;
            document.budget.step();
            const checkpoint = document.budget.checkpoint(); if (checkpoint) await checkpoint;
            const whitespace = value === " " || value === "\t" || value === "\v" || value === "\f" || value === "\r";
            if (whitespace && options.whitespace === "all") continue;
            if (whitespace && options.whitespace === "change") {
              if (previousWhitespace) continue;
              value = " ";
            }
            previousWhitespace = whitespace;
            if (options.ignoreCase && value >= "A" && value <= "Z") value = value.toLowerCase();
            pending += value;
            const code = value.codePointAt(0)!;
            pendingBytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
            if (!whitespace) lastNonWhitespace = position + pendingBytes;
            if (pending.length >= 4096) { const bytes = await flush(); if (bytes) yield bytes; }
          }
        }
      }
      const bytes = await flush(); if (bytes) yield bytes;
      if (storage) for (let offset = start; offset < lastNonWhitespace; offset += 16384) {
        yield await storage.read(8 + offset, Math.min(16384, lastNonWhitespace - offset));
      }
      // Only -b, -w, and -Z ignore an absent final LF.
      if (terminated || options.whitespace !== "exact" || options.ignoreTrailing) yield new Uint8Array([10]);
    }
  } finally { await storage?.close(); }
}

/** Ed compares a missing final LF as if it were present, after reporting it. */
export async function* terminatedSource(document: IndexedDocument): ByteSource {
  yield* document.range(0, document.size);
  if (document.size && (await document.data.read(8 + document.size - 1, 1))[0] !== 10) yield new Uint8Array([10]);
}
