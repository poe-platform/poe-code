import { StoredPathWriter } from "./stored-path.js";
import type { PdfIndexStorage } from "../cos/object-index.js";
import { PdfFileSource } from "../source.js";
import { parseContentSteps, type PdfContentEvent, type PdfContentParseResult } from "./parser.js";
import { parseContentRangeOperators, type ParseContentRangeOptions } from "./range-operator-parser.js";

/** Pull shared grammar events from caller-owned content storage. Inline images
 * borrow source ranges instead of collecting their payloads. With pathStorage,
 * path segments use caller-backed blocks that remain live until painting ends. */
export async function* parseContentRangeEvents(source: PdfFileSource, storage: PdfIndexStorage,
  options: ParseContentRangeOptions = {}): AsyncGenerator<PdfContentEvent, void, void> {
  const operators = parseContentRangeOperators(source, storage, options);
  let path = options.pathStorage ? new StoredPathWriter(options.pathStorage, options.signal) : undefined;
  const work = parseContentSteps({storedPaths:!!path});
  let failed = false;
  try {
    let step = work.next();
    while (!step.done) {
      options.signal?.throwIfAborted();
      let result: PdfContentParseResult;
      const request = step.value;
      switch (request.kind) {
        case "path-segment": await path!.append(request.segment); break;
        case "finish-path": result = await path!.finish(); path = new StoredPathWriter(options.pathStorage!, options.signal); break;
        case "operator": { const next = await operators.next(); result = next.done ? undefined : next.value; break; }
        case "inline-image": result = { kind: "range", source, start: request.start, end: request.end }; break;
        case "event": yield request.event; break;
      }
      step = work.next(result);
    }
  } catch (error) { failed = true; throw error; }
  finally {
    work.return();
    await operators.return().catch(error => { if (!failed) throw error; });
  }
}

/** Retain one decoded window; stage larger streams on caller storage.
 * The iterator owns staging; borrowed inline ranges are valid only until it is
 * closed. Decoding completes before the first event. Content and operand spill
 * share this cursor's staging limit; other cursors need enclosing admission. */
export async function* parseContentStreamEvents(input: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  storage: PdfIndexStorage, options: ParseContentRangeOptions = {}): AsyncGenerator<PdfContentEvent, void, void> {
  const chunkBytes = options.chunkBytes ?? 4096;
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 8) throw new RangeError("chunkBytes must be at least 8");
  const maxStagingBytes = options.maxStagingBytes ?? Infinity;
  const source = await PdfFileSource.fromDecodedStream(storage.fs, storage.directory, input, { ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}),
    chunkBytes, maxInputBytes: maxStagingBytes,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  let failed = false;
  try {
    yield* parseContentRangeEvents(source, storage, { ...options, maxStagingBytes: maxStagingBytes - source.size });
  } catch (error) { failed = true; throw error; }
  finally { await source.close().catch(error => { if (!failed) throw error; }); }
}
