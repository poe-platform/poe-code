import { StoredParserAttributes } from "./parser-attributes.js";
import { StoredStringMap as StoredNamespaces } from "./stored-map.js";
import { StoredXmlFrames } from "./frames.js";
import { normalizeXmlChunks, parseXmlSourceSteps, type XmlElement, type XmlAttribute, type XmlSourceRead, type XmlSourceSpan } from "@poe-code/safe-fs/core";
import { PagedStorage, PagedStorageCache, type PagedStorageContext } from "@poe-code/safe-fs/storage";
import { XmlBudget } from "./limits.js";

export type XmlEvent = Parameters<NonNullable<NonNullable<Parameters<typeof parseXmlSourceSteps>[1]>["events"]>>[0]
  | { type: "attribute"; attribute: XmlAttribute; element: XmlElement; continuation?: boolean };

/** Parse lazy input, or prevalidated recovery input, through one shared source/frame cache.
 * The parser retains only its current source window, tokens and the current frame. */
export async function parseStoredXml(
  source: AsyncIterable<string> | Iterable<string>,
  context: PagedStorageContext & { readonly registerCleanup?: (cleanup: () => Promise<void>) => void },
  budget: XmlBudget,
  recover?: (message: string) => void,
  consume?: (event: XmlEvent, namespaceParts: (reference: number) => AsyncIterable<string>, sourceParts: (span: XmlSourceSpan) => AsyncIterable<string>) => Promise<void>,
  options: { deferNamespaces?: boolean; deferContentNames?: boolean; deferElementNames?: boolean; deferAttributeNames?: boolean } = {},
): Promise<XmlElement> {
  const events = parseStoredXmlEvents(source, context, budget, recover, options, consume !== undefined);
  let step = await events.next();
  try {
    while (!step.done) {
      const { event, namespaceParts, sourceParts } = step.value;
      await consume?.(event, namespaceParts, sourceParts);
      step = await events.next();
    }
    return step.value;
  } finally { if (!step.done) await events.return(undefined as never); }
}

export async function* parseStoredXmlEvents(
  source: AsyncIterable<string> | Iterable<string>,
  context: PagedStorageContext & { readonly registerCleanup?: (cleanup: () => Promise<void>) => void },
  budget: XmlBudget,
  recover?: (message: string) => void,
  options: { deferNamespaces?: boolean; deferContentNames?: boolean; deferElementNames?: boolean; deferAttributeNames?: boolean } = {},
  emitEvents = true,
): AsyncGenerator<{
  event: XmlEvent;
  namespaceParts: (reference: number) => AsyncIterable<string>;
  sourceParts: (span: XmlSourceSpan) => AsyncIterable<string>;
}, XmlElement> {
  const cache = new PagedStorageCache();
  const storage = new PagedStorage(context, undefined, cache);
  const frameStorage = recover ? storage : new PagedStorage(context, undefined, cache);
  const input = normalizeXmlChunks(source, !recover);
  let sourceDone = false;
  try {
    context.registerCleanup?.(storage.close.bind(storage));
    if (frameStorage !== storage) context.registerCleanup?.(frameStorage.close.bind(frameStorage));
    const start = storage.allocate(0);
    let length = 0;
    async function readNext(): Promise<void> {
      const next = await input.next();
      if (next.done) { sourceDone = true; return; }
      const chunk = next.value;
      const bytes = new Uint8Array(chunk.length * 2), view = new DataView(bytes.buffer);
      for (let index = 0; index < chunk.length; index++) view.setUint16(index * 2, chunk.charCodeAt(index), true);
      await storage.append(bytes);
      length += chunk.length;
      // Match the buffered parser: an astral pair may extend a 512-unit window.
      const checkpoint = budget.tick(Math.min(chunk.length, 512)); if (checkpoint) await checkpoint;
    }
    if (recover) while (!sourceDone) await readNext();
    async function completeSourceRead(request: XmlSourceRead): Promise<void> {
      while (length <= request.offset && !sourceDone) await readNext();
      const count = Math.min(request.length, Math.max(0, length - request.offset));
      const bytes = await storage.read(start + request.offset * 2, count * 2);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const units = new Uint16Array(count);
      for (let index = 0; index < units.length; index++) units[index] = view.getUint16(index * 2, true);
      request.value = String.fromCharCode(...units);
      if (request.streaming) request.complete = sourceDone && request.offset + count === length;
    }
    async function* sourceParts(span: XmlSourceSpan): AsyncGenerator<string> {
      for (let offset = span.start; offset < span.end;) {
        const request: XmlSourceRead = { offset, length: Math.min(512, span.end - offset) };
        await completeSourceRead(request);
        let part = request.value!;
        const last = part.charCodeAt(part.length - 1);
        if (offset + part.length < span.end && last >= 0xd800 && last <= 0xdbff) part = part.slice(0, -1);
        if (!part.length) throw new TypeError("Incomplete XML name source span");
        const checkpoint = budget.tick(part.length); if (checkpoint) await checkpoint;
        yield part; offset += part.length;
      }
    }
    const queued: XmlEvent[] = [];
    const frames = new StoredXmlFrames(frameStorage);
    const attributes = new StoredParserAttributes(frameStorage, budget, sourceParts);
    const parser = parseXmlSourceSteps(recover ? length : undefined, {
      ...budget.limits, ...options, maxContentNodes: budget.limits.maxNodes, get expectedEncoding() { return budget.inputEncoding; }, retainTree: false, storeFrames: true, storeNamespaces: true, storeAttributes: true, fragmentAttributes: true, fragmentContent: true, compactDeclaration: true,
      ...(recover ? { recover } : {}), ...(emitEvents ? { events: (event: XmlEvent) => { queued.push(event); }, onAttribute: (attribute: XmlAttribute, element: XmlElement, continuation = false) => { queued.push({ type: "attribute", attribute, element, continuation }); } } : {}),
    });
    let step = parser.next();
    try {
      while (true) {
        for (const event of queued) yield { event, namespaceParts: reference => new StoredNamespaces(frameStorage, budget).valueParts(reference), sourceParts };
        queued.length = 0;
        if (step.done) { await frameStorage.close(); await storage.close(); return step.value; }
        if (typeof step.value === "number") {
          const checkpoint = budget.tick(step.value); if (checkpoint) await checkpoint;
        } else if ("attributeOperation" in step.value) {
          await attributes.execute(step.value);
        } else if ("namespaceOperation" in step.value) {
          const request = step.value;
          const scope = new StoredNamespaces(frameStorage, budget, request.scope.reference);
          const key = request.prefixSource ? await scope.storeString(sourceParts(request.prefixSource)) : request.prefix;
          if (request.namespaceOperation === "reference") {
            const reference = await scope.lookup(key);
            if (reference !== undefined) request.reference = reference;
            request.complete = true;
          } else if (request.namespaceOperation === "has") {
            request.found = await scope.lookup(key) !== undefined;
          } else if (request.namespaceOperation === "get") {
            const previous = await scope.get(key);
            if (previous !== undefined) request.value = previous;
            request.complete = true;
          } else {
            const previous = await scope.lookup(key);
            const value = request.value;
            const parts = typeof value === "string" ? value : (async function* () {
              for (const part of value) {
                if (typeof part === "string") yield part;
                else if (typeof part === "number") { const checkpoint = budget.tick(part); if (checkpoint) await checkpoint; }
                else await completeSourceRead(part);
              }
            })();
            const next = await scope.set(key, parts);
            request.result = { reference: next.reference, size: request.scope.size + (previous === undefined ? 1 : 0) };
          }
        } else if ("frameOperation" in step.value) {
          await frames.execute(step.value);
        } else {
          await completeSourceRead(step.value);
        }
        step = parser.next();
      }
    } finally { if (!step.done) parser.return(undefined as never); }
  } finally {
    try { if (!sourceDone) await input.return(undefined); }
    catch { /* Preserve the parser, input or cancellation failure. */ }
    try { await frameStorage.close(); }
    catch { /* Close the source even if frame retirement fails. */ }
    try { await storage.close(); }
    catch { /* Preserve the parser, input or cancellation failure. */ }
  }
}

export { parseStoredXml as parseXmlRecovery };
