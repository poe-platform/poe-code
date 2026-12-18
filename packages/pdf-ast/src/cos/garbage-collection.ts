import { applicationTrailer } from "./application-trailer.js";
import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import type { PdfMutableObjectStore } from "./mutable-object-store.js";
import type { PdfIndexStorage } from "./object-index.js";
import type { PdfCosNode } from "../ast.js";
import type { ParsedCosDocument } from "./parser.js";

/** Remove obsolete streams, including object-stream containers holding old values. */
export function discardUnreachableObjects(doc: ParsedCosDocument): void {
  const reachable = new Set<number>();
  const visited = new Set<PdfCosNode>();
  const pending: PdfCosNode[] = [doc.rootRef, ...Object.values(applicationTrailer(doc.trailer))];
  if (doc.infoRef) pending.push(doc.infoRef);
  if (doc.idArray) pending.push(doc.idArray);
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (visited.has(node)) continue;
    visited.add(node);
    if (node.kind === "ref") {
      if (reachable.has(node.objectNumber)) continue;
      const object = doc.objects.get(node.objectNumber);
      if (object && object.generationNumber === node.generationNumber) {
        reachable.add(node.objectNumber);
        pending.push(object.value);
      }
    } else if (node.kind === "array") {
      for (const item of node.items) pending.push(item);
    } else if (node.kind === "dict") {
      for (const entry of node.entries) pending.push(entry.value);
    } else if (node.kind === "stream") {
      pending.push(node.dict);
    }
  }
  for (const number of doc.objects.keys()) {
    if (!reachable.has(number)) doc.objects.delete(number);
  }
}

/** Sweep the edited retained graph without retaining document-wide membership or payloads. */
export async function discardUnreachableRetainedObjects(
  store: PdfMutableObjectStore, storage: PdfIndexStorage,
  roots: Pick<ParsedCosDocument, "rootRef" | "infoRef" | "idArray"> & Partial<Pick<ParsedCosDocument, "trailer">>, signal: AbortSignal, additionalRoots?: AsyncIterable<PdfCosNode>
): Promise<void> {
  // The sweep revisits the whole graph in arbitrary order. A mutable radix
  // table avoids rebuilding sorted runs and searching every run for each edge.
  const membership = new PagedStorage({ ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), fs: storage.fs, cwd: storage.directory, env: {}, signal });
  const reachable = new IntegerTable(membership);
  const queue = new PagedStorage({ ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), fs: storage.fs, cwd: storage.directory, env: {}, signal });
  const base = queue.allocate(0);
  let count = 0, failed = false, yieldedAt = performance.now();
  async function enqueue(value: PdfCosNode) {
    const pending = [value];
    while (pending.length) {
      signal.throwIfAborted();
      const node = pending.pop()!;
      if (node.kind === "ref") {
        if (await reachable.get(BigInt(node.objectNumber)) !== undefined) continue;
        const bytes = new Uint8Array(16), view = new DataView(bytes.buffer);
        view.setFloat64(0, node.objectNumber); view.setFloat64(8, node.generationNumber);
        await queue.write(queue.allocate(16), bytes); count++;
      } else if (node.kind === "array") {
        for (const item of node.items) pending.push(item);
      } else if (node.kind === "dict") {
        for (const entry of node.entries) pending.push(entry.value);
      } else if (node.kind === "stream") pending.push(node.dict);
    }
  }
  try {
    await enqueue(roots.rootRef);
    if (additionalRoots) for await (const root of additionalRoots) await enqueue(root);
    for (const value of Object.values(applicationTrailer(roots.trailer))) await enqueue(value);
    if (roots.infoRef) await enqueue(roots.infoRef);
    if (roots.idArray) await enqueue(roots.idArray);
    for (let index = 0; index < count; index++) {
      signal.throwIfAborted();
      if (index > 0 && index % 64 === 0 && (index % 512 === 0 || performance.now() - yieldedAt >= 8)) { await new Promise<void>(resolve => setTimeout(resolve, 0)); yieldedAt = performance.now(); }
      const bytes = await queue.read(base + index * 16, 16), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const number = view.getFloat64(0);
      if (await reachable.get(BigInt(number)) !== undefined) continue;
      const object = await store.get(number);
      if (!object || object.generationNumber !== view.getFloat64(8)) continue;
      await reachable.set(BigInt(number), 1n);
      await enqueue(object.value);
    }
    const deleteBase = queue.allocate(0); let deletions = 0;
    for await (const object of store.outputObjects()) {
      if (await reachable.get(BigInt(object.objectNumber)) !== undefined) continue;
      const bytes = new Uint8Array(8); new DataView(bytes.buffer).setFloat64(0, object.objectNumber);
      await queue.write(queue.allocate(8), bytes); deletions++;
    }
    for (let index = 0; index < deletions; index++) {
      const bytes = await queue.read(deleteBase + index * 8, 8);
      await store.delete(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat64(0));
    }
  } catch (error) { failed = true; throw error; }
  finally {
    const results = await Promise.allSettled([membership.close(), queue.close()]);
    if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason);
  }
}
