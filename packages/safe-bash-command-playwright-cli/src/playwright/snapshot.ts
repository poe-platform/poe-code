import { SnapshotReferenceError } from './snapshot-reference-error.js';
import { playwrightNativeTimeout } from "./resource-limit.js";
import type { PlaywrightPage, PlaywrightElementHandle, PlaywrightSnapshotHandle, PlaywrightSnapshotJSONCapture, PlaywrightFrame, PlaywrightSnapshotReferenceCapture, PlaywrightSnapshotReferenceBatch } from './adapter.js';
import { createFrameSnapshot } from './frame-snapshot.js';
import { captureNativePlaywrightSnapshot } from './native-snapshot.js';
import { captureNativePlaywrightJSON } from './native-json-snapshot.js';

export class SnapshotCleanupError extends AggregateError {}

export interface SnapshotLimits {
  /** Optional UTF-8 snapshot output budget; omission means unlimited. */
  readonly maxSnapshotBytes?: number | undefined;
  readonly maxSnapshotRefs?: number;
  readonly maxSnapshotDepth?: number | undefined;
}

interface SnapshotResource { dispose(): Promise<void> }
type SnapshotReference = {
  readonly kind: 'capsule';
  readonly capsule: PlaywrightSnapshotHandle;
  readonly slot: number;
  readonly frame: PlaywrightFrame;
  readonly identity: number;
  native?: PlaywrightElementHandle;
} | { readonly kind: 'native'; readonly page: PlaywrightPage; readonly ref: string; native?: PlaywrightElementHandle; resolving?: Promise<PlaywrightElementHandle | null>; readonly witness?: { batch: PlaywrightSnapshotReferenceBatch; index: number } };

async function nativeConnected(handle: PlaywrightElementHandle): Promise<boolean> {
  try {
    return await handle.evaluate(node => node.isConnected && (!node.ownerDocument || node.ownerDocument.defaultView?.document === node.ownerDocument));
  } catch { return false; }
}

function snapshotSignal(timeout: number, signal?: AbortSignal): AbortSignal {
  const signals = signal ? [signal] : [];
  if (timeout !== 0 && timeout !== Infinity) signals.push(AbortSignal.timeout(timeout));
  return AbortSignal.any(signals);
}

async function waitForSnapshot<Result>(operation: Promise<Result>, signal: AbortSignal): Promise<Result> {
  let onAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  try { return await Promise.race([operation, aborted]); }
  finally { signal.removeEventListener('abort', onAbort); }
}

// Bound browser RPC concurrency while draining every admitted acquisition on failure.
async function visitReferences<T>(entries: readonly T[], visit: (entry: T) => Promise<void>) {
  for (let index = 0; index < entries.length; index += 32) {
    const results = await Promise.allSettled(entries.slice(index, index + 32).map(visit));
    const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
    if (errors.length) throw new AggregateError(errors, 'Snapshot reference capture failed');
  }
}

class SnapshotStaleCaptureError extends Error {
  constructor() { super('Snapshot stale during capture'); }
}

async function captureStable<Result, Options extends { timeout?: number; root?: PlaywrightElementHandle }>(capture: (options: Options) => Promise<Result>, options: Options, signal?: AbortSignal): Promise<Result> {
  const timeout = playwrightNativeTimeout(options.timeout);
  const deadline = timeout === 0 ? undefined : Date.now() + timeout;
  try { return await capture(options); }
  catch (error) {
    // Retry only the read; a root handle may belong to the document that navigated away.
    if (!(error instanceof SnapshotStaleCaptureError) || options.root) throw error;
    signal?.throwIfAborted();
    const remaining = deadline === undefined ? 0 : deadline - Date.now();
    if (deadline !== undefined && remaining <= 0) throw error;
    return capture({ ...options, timeout: remaining });
  }
}

export function createSnapshotEngine(limits: SnapshotLimits, nextRef?: () => string) {
  for (const value of [limits?.maxSnapshotBytes, limits?.maxSnapshotRefs]) if (value !== undefined && value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) throw new RangeError('Invalid snapshot limit');
  if (limits.maxSnapshotDepth !== undefined && limits.maxSnapshotDepth !== Infinity && (!Number.isSafeInteger(limits.maxSnapshotDepth) || limits.maxSnapshotDepth < 0)) throw new RangeError('Invalid snapshot depth limit');
  const maxSnapshotBytes = limits.maxSnapshotBytes ?? Infinity;
  const maxSnapshotRefs = limits.maxSnapshotRefs ?? Infinity;
  let sequence = 0;
  let epoch = 0;
  const retirements = new Set<Promise<void>>();
  const work = new Set<Promise<unknown>>();
  let actions = 0;
  const deferredHandles = new Set<SnapshotResource>();
  const resources = new Set<SnapshotResource>();
  const refs = new Map<string, SnapshotReference>();
  const withReferences = <Result>(action: () => Promise<Result>): Promise<Result> => {
    const operation = (async () => {
      actions++;
      let result!: Result;
      let failure: { error: unknown } | undefined;
      try { result = await action(); }
      catch (error) { failure = { error }; }
      actions--;
      if (actions === 0) {
        const handles = [...deferredHandles];
        deferredHandles.clear();
        try { await retire(handles); }
        catch (error) {
          if (failure) throw new AggregateError([failure.error, error], 'Snapshot action and cleanup failed');
          throw error;
        }
      }
      if (failure) throw failure.error;
      return result;
    })();
    work.add(operation);
    void operation.then(() => work.delete(operation), () => work.delete(operation));
    return operation;
  };
  const retire = async (handles: readonly SnapshotResource[]) => {
    const tasks = [...new Set(handles)].map(handle => Promise.resolve().then(() => handle.dispose()));
    for (const task of tasks) { retirements.add(task); void task.then(() => retirements.delete(task), () => {}); }
    const results = await Promise.allSettled([...retirements]);
    const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
    if (errors.length) throw new SnapshotCleanupError(errors, 'Snapshot handle disposal failed');
  };
  const invalidate = async (drainActions = false) => {
    epoch++;
    const handles = [...resources];
    resources.clear();
    refs.clear();
    if (actions) {
      for (const handle of handles) deferredHandles.add(handle);
      await retire([]);
    } else await retire(handles);
    if (drainActions) {
      await Promise.allSettled([...work]);
      await retire([]);
    }
  };
  const nativeRefIssuer = async (page: PlaywrightPage, signal: AbortSignal) => {
    signal.throwIfAborted();
    // Check after native capture: child navigation can recycle an ID while
    // leaving the main document and its public references intact.
    const existing = new Map<string, string>();
    const batches = new Map<PlaywrightSnapshotReferenceBatch, readonly boolean[]>();
    for (const entry of refs.values()) if (entry.kind === 'native' && entry.page === page && entry.witness && !batches.has(entry.witness.batch)) {
      batches.set(entry.witness.batch, await waitForSnapshot(entry.witness.batch.connected({ signal }), signal));
    }
    await visitReferences([...refs], async ([issued, entry]) => {
      signal.throwIfAborted();
      if (entry.kind !== 'native' || entry.page !== page) return;
      const connected = entry.witness ? batches.get(entry.witness.batch)?.[entry.witness.index] : entry.native && await waitForSnapshot(nativeConnected(entry.native), signal);
      if (connected) existing.set(entry.ref, issued);
    });
    return (native?: string) => (native === undefined ? undefined : existing.get(native)) ?? nextRef?.() ?? `e${++sequence}`;
  };
  const prepareNativeCapture = (page: PlaywrightPage, captureReferences: PlaywrightSnapshotReferenceCapture | undefined, timeoutMs: number, signal?: AbortSignal) => {
    const captureSignal = snapshotSignal(timeoutMs, signal);
    let binding: { batch: PlaywrightSnapshotReferenceBatch; indices: Map<string, number> } | undefined;
    let fallbackIssuer: ((native?: string) => string) | undefined;
    const issued = new Map<string, string>();
    const previous = new Map<object, Map<number, { ref: string; issued: string }>>();
    for (const [issued, entry] of refs) if (entry.kind === 'native' && entry.page === page && entry.witness) {
      const identity = entry.witness.batch.identities[entry.witness.index];
      if (!identity) continue;
      let values = previous.get(identity.scope);
      if (!values) previous.set(identity.scope, values = new Map());
      values.set(identity.value, { ref: entry.ref, issued });
    }
    return {
      get binding() { return binding; },
      nextRef: (native?: string) => {
        if (fallbackIssuer) return fallbackIssuer(native);
        const ref = native === undefined ? undefined : issued.get(native);
        if (!ref) throw new Error('Snapshot reference was not bound');
        return ref;
      },
      prepareRefs: async (nativeRefs: readonly string[]) => {
        if (!captureReferences) { fallbackIssuer = await nativeRefIssuer(page, captureSignal); return; }
        captureSignal.throwIfAborted();
        const batch = await waitForSnapshot(captureReferences(page, nativeRefs, { signal: captureSignal, timeoutMs }), captureSignal);
        const indices = new Map<string, number>();
        for (let index = 0; index < nativeRefs.length; index++) {
          const native = nativeRefs[index]!;
          const identity = batch.identities[index];
          const old = identity && previous.get(identity.scope)?.get(identity.value);
          issued.set(native, old?.ref === native ? old.issued : nextRef?.() ?? `e${++sequence}`);
          indices.set(native, index);
        }
        binding = { batch, indices };
      },
    };
  };
  const publish = async (pending: Map<string, SnapshotReference>, acquired: Set<SnapshotResource>) => {
    const old = [...resources];
    refs.clear(); resources.clear();
    for (const [ref, entry] of pending) {
      refs.set(ref, entry);
      if (entry.native) acquired.add(entry.native);
    }
    for (const resource of acquired) resources.add(resource);
    acquired.clear();
    const discarded = old.filter(resource => !resources.has(resource));
    if (actions) for (const resource of discarded) deferredHandles.add(resource);
    else await retire(discarded);
  };
  const publishNative = async (page: PlaywrightPage, captured: Map<string, string>, capturedEpoch: number, timeout: number, signal?: AbortSignal, binding?: { batch: PlaywrightSnapshotReferenceBatch; indices: Map<string, number> }) => {
    const pending = new Map<string, SnapshotReference>();
    const acquired = new Set<SnapshotResource>();
    try {
      if (binding) {
        const { batch, indices } = binding;
        for (const [issued, ref] of captured) {
          const previous = refs.get(issued);
          const index = indices.get(ref)!;
          const entry: SnapshotReference = { kind: 'native', page, ref, witness: { batch, index } };
          const identity = batch.identities[index];
          const old = previous?.kind === 'native' && previous.witness ? previous.witness.batch.identities[previous.witness.index] : undefined;
          if (previous?.kind === 'native' && previous.page === page && previous.ref === ref && identity && old?.scope === identity.scope && old.value === identity.value) {
            if (previous.native) entry.native = previous.native;
            if (previous.resolving) entry.resolving = previous.resolving;
          }
          pending.set(issued, entry);
        }
      } else {
        await visitReferences([...captured], async ([issued, ref]) => {
          signal?.throwIfAborted();
          const previous = refs.get(issued);
          if (previous?.kind === 'native' && previous.page === page && previous.ref === ref) {
            pending.set(issued, previous);
            return;
          }
          // Bind at capture time: native IDs can be recycled by a replacement document.
          const entry: SnapshotReference = { kind: 'native', page, ref };
          pending.set(issued, entry);
          const locator = page.locator(`aria-ref=${ref}`);
          let handles: PlaywrightElementHandle[] = [];
          try {
            if (locator.elementHandles) handles = await locator.elementHandles();
            else if (locator.elementHandle && (!locator.count || await locator.count() === 1)) {
              const handle = await locator.elementHandle({ timeout });
              if (handle) handles = [handle];
            }
          } catch { return; } // Missing/destroyed targets remain tombstones, never late-bound.
          for (const handle of handles) acquired.add(handle);
          if (handles.length === 1) entry.native = handles[0]!;
          else {
            for (const handle of handles) acquired.delete(handle);
            await retire(handles);
          }
        });
      }
      signal?.throwIfAborted();
      if (capturedEpoch !== epoch) throw new SnapshotStaleCaptureError();
      await publish(pending, acquired);
    } catch (error) {
      try { await retire([...acquired]); }
      catch (cleanup) { throw new SnapshotCleanupError([...(error instanceof AggregateError ? error.errors : [error]), ...(cleanup instanceof AggregateError ? cleanup.errors : [cleanup])], 'Snapshot capture and cleanup failed'); }
      throw error;
    }
  };
  const capture = async (page: PlaywrightPage, signal?: AbortSignal, options: { depth?: number; boxes?: boolean; root?: PlaywrightElementHandle; timeout?: number; captureReferences?: PlaywrightSnapshotReferenceCapture } = {}): Promise<string> => captureStable(async options => {
    signal?.throwIfAborted();
    if (page.ariaSnapshot || page._snapshotForAI) {
      const capturedEpoch = epoch;
      const native = prepareNativeCapture(page, options.captureReferences, playwrightNativeTimeout(options.timeout), signal);
      const captured = await captureNativePlaywrightSnapshot(page, { maxBytes: maxSnapshotBytes, maxRefs: maxSnapshotRefs,
        nextRef: native.nextRef, ...(native.prepareRefs ? { prepareRefs: native.prepareRefs } : {}), ...(signal ? { signal } : {}),
        ...options,
      });
      signal?.throwIfAborted();
      if (capturedEpoch !== epoch) throw new SnapshotStaleCaptureError();
      await publishNative(page, captured.refs, capturedEpoch, playwrightNativeTimeout(options.timeout), signal, native.binding);
      if (capturedEpoch !== epoch) throw new SnapshotStaleCaptureError();
      return captured.text;
    }
    if (typeof page.frames !== 'function') throw new Error('Snapshot engine unsupported: public frame evaluation required');
    const rootFrame = options.root ? await options.root.ownerFrame?.() : undefined;
    if (options.root && !rootFrame) throw new Error('Snapshot root frame unavailable');
    const frames = rootFrame ? [rootFrame] : page.frames();
    if (frames.some(frame => typeof frame.evaluateHandle !== 'function')) throw new Error('Snapshot engine unsupported: public frame evaluation required');
    const capturedEpoch = epoch;
    const acquired = new Set<SnapshotResource>();
    const pending = new Map<string, SnapshotReference>();
    let text = '';
    let bytes = 0;
    try {
      for (const frame of frames) {
        signal?.throwIfAborted();
        const capsule = await frame.evaluateHandle!(createFrameSnapshot, {
          maxSnapshotBytes: maxSnapshotBytes - bytes,
          maxSnapshotRefs: maxSnapshotRefs - pending.size,
          ...(options.root ? { root: options.root } : {}),
          ...(options.depth === undefined ? {} : { depth: options.depth }),
          ...(options.boxes === undefined ? {} : { boxes: options.boxes }),
        });
        acquired.add(capsule);
        signal?.throwIfAborted();
        const admission = await capsule.evaluate(value => ({ status: value.status, count: value.count, identities: value.identities }), undefined);
        if (admission.status === 'ref-limit' || admission.count > maxSnapshotRefs - pending.size) throw new PlaywrightSnapshotLimitError('Snapshot ref limit exceeded');
        if (admission.status !== 'ok' || !Number.isSafeInteger(admission.count) || admission.count < 0) throw new Error('Snapshot capture failed');
        const existing = new Map<number, string>();
        const liveCapsules = new Map<PlaywrightSnapshotHandle, readonly boolean[]>();
        for (const [issued, entry] of refs) if (entry.kind === 'capsule' && entry.frame === frame) {
          let live = liveCapsules.get(entry.capsule);
          if (!live) {
            try {
              live = await entry.capsule.evaluate(value => value.nodes.map(node => node.isConnected && (!node.ownerDocument || node.ownerDocument.defaultView?.document === node.ownerDocument)), undefined);
            } catch { live = []; }
            liveCapsules.set(entry.capsule, live);
          }
          if (live[entry.slot]) existing.set(entry.identity, issued);
        }
        const frameRefs: string[] = [];
        for (let slot = 0; slot < admission.count; slot++) {
          const identity = admission.identities[slot]!;
          const ref = existing.get(identity) ?? nextRef?.() ?? `e${++sequence}`;
          frameRefs.push(ref);
          pending.set(ref, { kind: 'capsule', capsule, slot, frame, identity });
        }
        signal?.throwIfAborted();
        const rendered = await capsule.evaluate((value, frameRefs) => value.render(frameRefs), frameRefs);
        if (rendered.status === 'byte-limit') throw new PlaywrightSnapshotLimitError('Snapshot byte limit exceeded');
        if (rendered.status !== 'ok' || typeof rendered.text !== 'string') throw new Error('Snapshot capture failed');
        if (maxSnapshotBytes !== Infinity) {
          bytes += new TextEncoder().encode(rendered.text).byteLength;
          if (bytes > maxSnapshotBytes) throw new PlaywrightSnapshotLimitError('Snapshot byte limit exceeded');
        }
        text += rendered.text;
      }
      signal?.throwIfAborted();
      if (capturedEpoch !== epoch) throw new SnapshotStaleCaptureError();
      await publish(pending, acquired);
      if (capturedEpoch !== epoch) throw new SnapshotStaleCaptureError();
      return text;
    } catch (error) {
      try { await retire([...acquired]); }
      catch (cleanup) {
        throw new SnapshotCleanupError([...(error instanceof AggregateError ? error.errors : [error]), ...(cleanup instanceof AggregateError ? cleanup.errors : [cleanup])], 'Snapshot capture and cleanup failed');
      }
      throw error;
    }
  }, options, signal).catch(async error => {
    try { await invalidate(); } catch (cleanup) { throw new SnapshotCleanupError([...(error instanceof AggregateError ? error.errors : [error]), ...(cleanup instanceof AggregateError ? cleanup.errors : [cleanup])], 'Snapshot capture and cleanup failed'); }
    throw error;
  });
  const resolveReference = async (ref: string, signal: AbortSignal): Promise<PlaywrightElementHandle> => {
    signal.throwIfAborted();
    const reference = refs.get(ref);
    if (!reference) throw new SnapshotReferenceError(`Ref ${ref} not found in the current page snapshot. Try capturing new snapshot.`);
    const capturedEpoch = epoch;
    if (reference.kind === 'native') {
      if (!reference.native && reference.witness) {
        reference.resolving ??= (async () => {
          let handle: PlaywrightElementHandle | null;
          try { handle = await reference.witness!.batch.resolve(reference.witness!.index, { signal }); }
          catch (error) { throw new SnapshotCleanupError([error], 'Snapshot reference acquisition failed'); }
          if (handle) {
            const current = refs.get(ref);
            const identity = reference.witness!.batch.identities[reference.witness!.index];
            const currentIdentity = current?.kind === 'native' && current.witness ? current.witness.batch.identities[current.witness.index] : undefined;
            const same = current === reference || identity && currentIdentity?.scope === identity.scope && currentIdentity.value === identity.value;
            if (signal.aborted || capturedEpoch !== epoch || !same) { await retire([handle]); signal.throwIfAborted(); throw new SnapshotReferenceError(`Snapshot ref stale: ${ref}; snapshot again`); }
            resources.add(handle);
            reference.native = handle;
            if (current?.kind === 'native') current.native = handle;
          }
          return handle;
        })();
        const resolving = reference.resolving;
        try { await resolving; }
        finally {
          if (reference.resolving === resolving) delete reference.resolving;
          const current = refs.get(ref);
          if (current?.kind === 'native' && current.resolving === resolving) delete current.resolving;
        }
      }
      if (!reference.native || !await nativeConnected(reference.native) || capturedEpoch !== epoch) throw new SnapshotReferenceError(`Snapshot ref stale: ${ref}; snapshot again`);
      const current = refs.get(ref);
      if (current?.kind !== 'native' || current.native !== reference.native) throw new SnapshotReferenceError(`Snapshot ref stale: ${ref}; snapshot again`);
      return reference.native;
    }
    let connected = false;
    try {
      connected = await reference.capsule.evaluate((capsule, slot) => {
        const node = capsule.nodes[slot];
        return !!node && node.isConnected && (!node.ownerDocument || node.ownerDocument.defaultView?.document === node.ownerDocument);
      }, reference.slot);
    } catch { connected = false; }
    signal.throwIfAborted();
    if (!connected || capturedEpoch !== epoch) throw new SnapshotReferenceError(`Snapshot ref stale: ${ref}; snapshot again`);
    if (!reference.native) {
      const handle = await reference.capsule.evaluateHandle((capsule, slot) => capsule.nodes[slot], reference.slot);
      const native = handle.asElement();
      if (!native || signal.aborted || capturedEpoch !== epoch) {
        await retire([handle]);
        signal.throwIfAborted();
        throw new SnapshotReferenceError(`Snapshot ref stale: ${ref}; snapshot again`);
      }
      resources.add(handle);
      reference.native = native;
    }
    return reference.native;
  };
  const resolve = async (ref: string, timeout = 0, signal?: AbortSignal): Promise<PlaywrightElementHandle> => {
    const actionSignal = snapshotSignal(timeout, signal);
    actionSignal.throwIfAborted();
    try { return await waitForSnapshot(resolveReference(ref, actionSignal), actionSignal); }
    catch (error) {
      // Opaque acquisition can finish after cancellation. Retire its late handle
      // above, and require the caller to retire the uncertain browser lease now.
      if (actionSignal.aborted) throw new SnapshotCleanupError([error], 'Snapshot reference acquisition interrupted');
      throw error;
    }
  };
  const captureJSON = async (page: PlaywrightPage, signal?: AbortSignal, options: { depth?: number; boxes?: boolean; root?: PlaywrightElementHandle; timeout?: number; captureJSON?: PlaywrightSnapshotJSONCapture; captureReferences?: PlaywrightSnapshotReferenceCapture } = {}) => captureStable(async options => {
    const capturedEpoch = epoch;
    const native = prepareNativeCapture(page, options.captureReferences, playwrightNativeTimeout(options.timeout), signal);
    const captured = await captureNativePlaywrightJSON(page, { maxBytes: maxSnapshotBytes, maxDepth: limits.maxSnapshotDepth, maxRefs: maxSnapshotRefs,
      nextRef: native.nextRef, ...(native.prepareRefs ? { prepareRefs: native.prepareRefs } : {}), ...(signal ? { signal } : {}), ...options });
    signal?.throwIfAborted();
    if (capturedEpoch !== epoch) throw new SnapshotStaleCaptureError();
    await publishNative(page, captured.refs, capturedEpoch, playwrightNativeTimeout(options.timeout), signal, native.binding);
    if (capturedEpoch !== epoch) throw new SnapshotStaleCaptureError();
    return captured.tree;
  }, options, signal).catch(async error => {
    try { await invalidate(); } catch (cleanup) { throw new SnapshotCleanupError([...(error instanceof AggregateError ? error.errors : [error]), ...(cleanup instanceof AggregateError ? cleanup.errors : [cleanup])], 'Snapshot capture and cleanup failed'); }
    throw error;
  });
  return { capture, captureJSON, resolve, invalidate, withReferences, nativeSelector(ref: string): string | undefined {
    const reference = refs.get(ref);
    return reference?.kind === 'native' ? `aria-ref=${reference.ref}` : undefined;
  } };
}
import { PlaywrightSnapshotLimitError } from './resource-limit.js';
