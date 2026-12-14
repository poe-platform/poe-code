import { qdfOutput } from "./qdf-writer.js";
import { dictGet } from "../ast.js";
import { PdfFileSource } from "../source.js";
import { linearizedOutput } from "./linearized-writer.js";
import { restoreStringFormats, type PdfMutableObjectStore } from "./mutable-object-store.js";
import type { PdfIndexStorage } from "./object-index.js";
import { parseCosRangeObject } from "./range-parser.js";
import { serializeRetainedCosDocumentChunks, type PdfRetainedOutputObject, type PdfSerializedOutputObject, type SerializeRetainedCosOptions } from "./retained-writer.js";

type OutputObject = PdfRetainedOutputObject | PdfSerializedOutputObject;

/** Stage serialized bodies once so generated page trees and encrypted streams
 * use the same layout as ordinary objects, without collecting stream bytes. */
export async function* serializeLinearizedRetainedChunks(store: PdfMutableObjectStore, storage: PdfIndexStorage,
  options: Omit<SerializeRetainedCosOptions, "objects"> & { readonly linearize?: boolean; readonly qdf?: boolean },
  objects: () => AsyncIterable<OutputObject>, knownStructural: readonly number[] = []): AsyncGenerator<Uint8Array, void, void> {
  const signal = options.signal ?? new AbortController().signal;
  let linearize = options.linearize;
  if (!linearize) for await (const identity of store.identities()) {
    if (knownStructural.includes(identity.objectNumber)) continue;
    const object = (await store.get(identity.objectNumber))!;
    if (!object.stream && object.value.kind === "dict" && dictGet(object.value, "Linearized")) { linearize = true; break; }
  }
  if (!linearize && !options.qdf) { yield* serializeRetainedCosDocumentChunks({ ...options, objects: objects() }, storage); return; }
  const offsets = new Map<number, { start: number; end: number }>();
  const source = await PdfFileSource.fromStream(storage.fs, storage.directory,
    serializeRetainedCosDocumentChunks({ ...options, objects: objects(), onObjectWritten(number, start, end) { offsets.set(number, { start, end }); } }, storage),
    { ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), signal, chunkBytes: Math.min(options.chunkBytes ?? 16384, 16384), maxInputBytes: options.maxOutputBytes ?? Infinity });
  // The stage is private and complete. Parse owned copies one window at a time;
  // receipt checks still run on every acquisition, including source cache hits.
  let window: { start: number; bytes: Uint8Array; release: (() => void) | undefined } | undefined;
  let objectEnd = source.size;
  const parserSource = {
    // The writer already knows each object's boundary. Stop lexer read-ahead
    // there so small dictionaries can share the acquired window.
    get size() { return objectEnd; }, chunkBytes: source.chunkBytes, memoryBudget: source.memoryBudget,
    retainMemory: source.retainMemory.bind(source), stream: source.stream.bind(source),
    async read(position: number, length: number, readSignal?: AbortSignal): Promise<Uint8Array> {
      signal.throwIfAborted(); readSignal?.throwIfAborted();
      length = Math.min(length, source.size - position);
      if (!window || position < window.start || position + length > window.start + window.bytes.length) {
        window?.release?.(); window = undefined;
        const size = Math.min(source.chunkBytes, source.size - position);
        const release = storage.memoryBudget?.reserve(size);
        try { window = { start: position, bytes: await source.read(position, size, readSignal ?? signal), release }; }
        catch (error) { release?.(); throw error; }
      }
      return window.bytes.slice(position - window.start, position - window.start + length);
    },
  };
  let failed = false;
  try {
    const work = (options.qdf && !options.linearize ? qdfOutput : linearizedOutput)([...offsets.keys()].sort((a, b) => a - b), options);
    let step = work.next(), turns = 0;
    while (!step.done) {
      signal.throwIfAborted();
      if (++turns % 64 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (step.value instanceof Uint8Array) { yield step.value; step = work.next(); }
      else if (!step.value) step = work.next();
      else {
        const request = step.value, id = "object" in request ? request.object : request.stream;
        const offset = offsets.get(id);
        if (offset === undefined) { step = work.next({ value: { kind: "null" } }); continue; }
        objectEnd = offset.end;
        const object = await parseCosRangeObject(parserSource, offset.start, { signal });
        if ("object" in request) step = work.next({ value: restoreStringFormats(object.value), generationNumber: object.generationNumber, ...(object.stream ? { streamLength: object.stream.end - object.stream.start } : {}) });
        else {
          if (object.stream) yield* source.stream(object.stream.start, object.stream.end - object.stream.start, signal);
          step = work.next();
        }
      }
    }
  } catch (error) { failed = true; throw error; }
  finally { window?.release?.(); await source.close().catch(error => { if (!failed) throw error; }); }
}
