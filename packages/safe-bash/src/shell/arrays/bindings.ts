import { arrayIndexValue, type ArrayIndex } from "./syntax.js";
import { bytesToHex } from "../../byte-encoding.js";
import { dynamicVariableNames } from "../dynamic-variables.js";
import { Admission, ArrayFailure, ArrayOwner, exactSum } from "./ledger.js";
import type { Tickets } from "./ledger.js";
import { shellValueByteLength, shellValueBytes, shellValueFromBytes, shellValueRetainedBytes, shellValueText } from "../../contracts/value.js";
import type { ShellValue } from "../../contracts/value.js";

export const controlNames: ReadonlySet<string> = new Set([
  "PATH", "PWD", "OLDPWD", "HOME", "CDPATH", "IFS", "OPTIND", "OPTERR", "REPLY", "LANG", "LC_ALL", "LC_CTYPE", ...dynamicVariableNames, "LINENO", "BASH_ARGV0",
]);

export class OwnedText {
  references = 1;

  constructor(public shellValue: ShellValue, public bytes: number, readonly admission: Admission) {}

  get value(): string { return shellValueText(this.shellValue); }

  retain(): this {
    if (!this.references || this.admission.released) throw new ArrayFailure("cell ownership is released");
    if (this.references === Number.MAX_SAFE_INTEGER) throw new ArrayFailure("reference capacity is not representable");
    this.references++;
    return this;
  }

  release(): void {
    if (this.references && --this.references === 0) this.admission.release();
  }
}

export function tryTextTokenSync(owner: ArrayOwner, value: ShellValue, signal: AbortSignal): OwnedText | undefined {
  signal.throwIfAborted();
  owner.assertOpen();
  if (typeof value !== "string") return undefined;
  if (value.length > 512) return undefined;
  if (!owner.ledger.tryCheckpointSync(signal, value.length)) return undefined;
  owner.chargeWork(value.length);
  let bytes = 0;
  for (let offset = 0; offset < value.length;) {
    const c0 = value.charCodeAt(offset);
    if (c0 <= 0x7f) {
      bytes++;
      offset++;
      continue;
    }
    const code = value.codePointAt(offset)!;
    bytes = exactSum(bytes, code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4);
    offset += code > 0xffff ? 2 : 1;
  }
  const admission = owner.reserve({ payload: bytes, metadata: 32, work: 4 });
  return new OwnedText(value, bytes, admission);
}

export async function textToken(owner: ArrayOwner, value: ShellValue, signal: AbortSignal): Promise<OwnedText> {
  signal.throwIfAborted();
  owner.assertOpen();
  if (typeof value !== "string") {
    const bytes = shellValueByteLength(value);
    const metadata = exactSum(32, shellValueRetainedBytes(value) - bytes);
    await owner.ledger.checkpoint(signal, 4);
    signal.throwIfAborted();
    const admission = owner.reserve({ payload: bytes, metadata, work: 4 });
    return new OwnedText(value, bytes, admission);
  }
  let bytes = 0;
  for (let offset = 0; offset < value.length;) {
    const end = Math.min(value.length, offset + 64);
    const step = end - offset;
    owner.chargeWork(step);
    while (offset < end) {
      const code = value.codePointAt(offset)!;
      bytes = exactSum(bytes, code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4);
      offset += code > 0xffff ? 2 : 1;
    }
    const pending = owner.ledger.checkpoint(signal, step);
    if (pending) await pending;
  }
  await owner.ledger.checkpoint(signal, 0);
  signal.throwIfAborted();
  const admission = owner.reserve({ payload: bytes, metadata: 32, work: 4 });
  return new OwnedText(value, bytes, admission);
}

export async function valueToken(owner: ArrayOwner, value: ShellValue, signal: AbortSignal): Promise<OwnedText> {
  if (typeof value === "string") return textToken(owner, value, signal);
  const bytes = shellValueByteLength(value);
  const temporary = owner.reserve({ payload: bytes * 3, metadata: 64, work: 4 });
  try {
    const input = shellValueBytes(value);
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    let text: string | undefined = "";
    for (let offset = 0; offset < bytes; offset += 1024) {
      const end = Math.min(bytes, offset + 1024);
      owner.chargeWork(end - offset);
      const pending = owner.ledger.checkpoint(signal, end - offset);
      if (pending) await pending;
      if (text !== undefined) try { text += decoder.decode(input.subarray(offset, end), { stream: end < bytes }); }
      catch (error) {
        if (!(error instanceof TypeError) || "code" in error && error.code !== "ERR_ENCODING_INVALID_ENCODED_DATA") throw error;
        text = undefined;
      }
    }
    if (text !== undefined) {
      signal.throwIfAborted();
      // Successful fatal decoding preserves the original UTF-8 length, including BOMs.
      const admission = owner.reserve({ payload: bytes, metadata: 32, work: exactSum(text.length, 4) });
      return new OwnedText(text, bytes, admission);
    }
    // Invalid UTF-8 needs an owned raw copy and its decoded projection.
    const admission = owner.reserve({ payload: bytes * 4, metadata: 128, work: 4 });
    try {
      const raw = shellValueFromBytes(input);
      return new OwnedText(raw, bytes, admission);
    } catch (error) { admission.release(); throw error; }
  } finally { temporary.release(); }
}

export interface Element {
  readonly text: OwnedText | undefined;
  readonly slot: Admission;
}

export class IndexedBinding {
  readonly values = new Map<ArrayIndex, Element>();
  readonly keys = new Map<string, { index: ArrayIndex; text: OwnedText; admission: Admission }>();
  readonly keyByIndex = new Map<ArrayIndex, string>();
  _stashValues?: Map<ArrayIndex, Element> | undefined;
  _stashKeys?: Map<string, { index: ArrayIndex; text: OwnedText; admission: Admission }> | undefined;
  _stashKeyByIndex?: Map<ArrayIndex, string> | undefined;
  _denseSlots?: Element[] | undefined;
  _denseKeyPrefix?: string | undefined;
  declare _denseMul?: number;
  declare _denseLim?: number;
  declare _denseBytes?: number;
  declare _denseVersion?: number;
  declare _lastMapfileStr?: string;
  declare _lastMapfileVer?: number;
  declare _mapfileValues?: Map<ArrayIndex, Element>;
  declare _spareEmptyValues?: Map<ArrayIndex, Element>;

  restoreStashedFull(count: number): boolean {
    if (this.values.size !== 0 || this.associative || !this._mapfileValues || this._mapfileValues.size !== count) return false;
    this._spareEmptyValues = this.values;
    (this as { values: Map<ArrayIndex, Element> }).values = this._mapfileValues;
    this.maximum = count - 1;
    this.assigned = true;
    return true;
  }

  restoreStashedDense(limit: number, keyPrefix?: string): Element[] | undefined {
    if (this.values.size !== 1 || !this._stashValues || this._stashValues.size !== limit - 1) return undefined;
    const slot0 = this.values.get(0);
    if (!slot0 || slot0.text?.references !== 1) return undefined;
    if (!this.associative) {
      if (!this._denseSlots || this._denseSlots.length !== limit || this._denseSlots[0] !== slot0) {
        const arr = new Array<Element>(limit);
        arr[0] = slot0;
        for (let k = 1; k < limit; k++) {
          const sl = this._stashValues.get(k);
          if (!sl || sl.text?.references !== 1) return undefined;
          arr[k] = sl;
        }
        this._denseSlots = arr;
      }
      this._stashValues.set(0, slot0);
      this.values.clear();
      const fullVals = this._stashValues;
      this._stashValues = this.values;
      (this as { values: Map<ArrayIndex, Element> }).values = fullVals;
      this.maximum = limit - 1;
      this.assigned = true;
      return this._denseSlots;
    }
    if (keyPrefix === undefined || this.keys.size !== 1 || !this._stashKeys || this._stashKeys.size !== limit - 1 || !this._stashKeyByIndex || this._stashKeyByIndex.size !== limit - 1) {
      return undefined;
    }
    const id0 = this.keyByIndex.get(0);
    const k0 = id0 !== undefined ? this.keys.get(id0) : undefined;
    if (!k0 || k0.text.shellValue !== keyPrefix + "0") return undefined;
    if (!this._denseSlots || this._denseSlots.length !== limit || this._denseSlots[0] !== slot0 || this._denseKeyPrefix !== keyPrefix) {
      const arr = new Array<Element>(limit);
      arr[0] = slot0;
      for (let k = 1; k < limit; k++) {
        const sl = this._stashValues.get(k);
        const kid = this._stashKeyByIndex.get(k);
        const ke = kid !== undefined ? this._stashKeys.get(kid) : undefined;
        if (!sl || sl.text?.references !== 1 || !ke || ke.index !== k || ke.text.shellValue !== keyPrefix + String(k)) return undefined;
        arr[k] = sl;
      }
      this._denseSlots = arr;
      this._denseKeyPrefix = keyPrefix;
    }
    this._stashValues.set(0, slot0);
    this._stashKeys.set(id0!, k0);
    this._stashKeyByIndex.set(0, id0!);
    this.values.clear();
    this.keys.clear();
    this.keyByIndex.clear();
    const fullVals = this._stashValues;
    const fullKeys = this._stashKeys;
    const fullKeyByIdx = this._stashKeyByIndex;
    this._stashValues = this.values;
    this._stashKeys = this.keys;
    this._stashKeyByIndex = this.keyByIndex;
    (this as { values: Map<ArrayIndex, Element> }).values = fullVals;
    (this as { keys: typeof fullKeys }).keys = fullKeys;
    (this as { keyByIndex: typeof fullKeyByIdx }).keyByIndex = fullKeyByIdx;
    this.maximum = limit - 1;
    this.assigned = true;
    return this._denseSlots;
  }

  softClearForReuse(): void {
    this.loopSnapshot?.admission.release();
    this.orderedIndices?.admission.release();
    if (this.values.size === 0 && this.keys.size === 0) return;
    // Recycled storage may have been modified since its contents were cached.
    if (this._denseVersion !== this.version) {
      this._denseSlots = undefined;
      this._denseKeyPrefix = undefined;
      delete this._denseBytes;
    }
    if (this._lastMapfileVer !== this.version) delete this._lastMapfileStr;
    if (this._mapfileValues && this.values === this._mapfileValues) {
      const emptyVals = this._spareEmptyValues ?? new Map<ArrayIndex, Element>();
      if (emptyVals.size > 0) emptyVals.clear();
      (this as { values: Map<ArrayIndex, Element> }).values = emptyVals;
    } else {
      // Keep only the latest cleared generation; unused older cells cannot accumulate.
      const emptyVals = this._stashValues ?? new Map<ArrayIndex, Element>();
      for (const element of emptyVals.values()) element.slot.release();
      emptyVals.clear();
      this._stashValues = this.values;
      (this as { values: Map<ArrayIndex, Element> }).values = emptyVals;
    }
    if (this.associative) {
      const emptyKeys = this._stashKeys ?? new Map<string, { index: ArrayIndex; text: OwnedText; admission: Admission }>();
      const emptyKeyByIdx = this._stashKeyByIndex ?? new Map<ArrayIndex, string>();
      for (const entry of emptyKeys.values()) entry.admission.release();
      emptyKeys.clear();
      emptyKeyByIdx.clear();
      this._stashKeys = this.keys;
      this._stashKeyByIndex = this.keyByIndex;
      (this as { keys: typeof emptyKeys }).keys = emptyKeys;
      (this as { keyByIndex: typeof emptyKeyByIdx }).keyByIndex = emptyKeyByIdx;
    }
    this.maximum = -1;
  }
  private orderedIndices?: { indices: readonly ArrayIndex[]; version: number; admission: Admission } | undefined;
  maximum: ArrayIndex = -1;
  generation = 0;
  private loopSnapshot?: { values: readonly ShellValue[]; bytes: number; metadata: number; admission: Admission } | undefined;
  private _version = 0;
  get version(): number { return this._version; }
  set version(version: number) {
    this.loopSnapshot?.admission.release();
    this._version = version;
  }
  references = 1;
  assigned = false;

  private constructor(readonly owner: ArrayOwner, readonly associative = false) {}

  static create(parent: ArrayOwner, associative = false): IndexedBinding {
    const owner = ArrayOwner.create(parent.ledger, parent);
    try {
      owner.reserve({ wrappers: 1, metadata: 128, work: 7 });
      return new IndexedBinding(owner, associative);
    } catch (error) {
      void owner.close();
      throw error;
    }
  }

  async keyIdentity(value: ShellValue, owner: ArrayOwner, signal: AbortSignal): Promise<string> {
    const length = shellValueByteLength(value);
    if (!length) throw new ArrayFailure("bad array subscript");
    const admission = owner.reserve({ payload: length * 5, metadata: 64 + length * 16, work: length + 2 });
    try {
      const bytes = shellValueBytes(value);
      if (bytes.length <= 4096) {
        const pending = owner.ledger.checkpoint(signal, bytes.length);
        if (pending) await pending;
        return bytesToHex(bytes);
      }
      const parts: string[] = [];
      for (let offset = 0; offset < bytes.length; offset += 4096) {
        const end = Math.min(bytes.length, offset + 4096);
        const pending = owner.ledger.checkpoint(signal, end - offset);
        if (pending) await pending;
        parts.push(bytesToHex(bytes.subarray(offset, end)));
      }
      return parts.join("");
    } finally { admission.release(); }
  }

  findKey(identity: string): ArrayIndex | undefined { return this.keys.get(identity)?.index; }

  async keyIndex(value: ShellValue, owner: ArrayOwner, signal: AbortSignal, create = false): Promise<ArrayIndex | undefined> {
    const identity = await this.keyIdentity(value, owner, signal);
    if (!create) return this.findKey(identity);
    const existing = this.keys.get(identity);
    if (existing) return existing.index;
    const index = arrayIndexValue(BigInt(this.maximum) + 1n);
    const admission = this.owner.reserve({ metadata: 128 + identity.length * 2, work: 8 });
    let text: OwnedText;
    try { text = await valueToken(this.owner, value, signal); }
    catch (error) { admission.release(); throw error; }
    const entry = { index, text, admission };
    admission.cleanup = () => {
      if (this.keys.get(identity) === entry) { this.keys.delete(identity); this.keyByIndex.delete(index); }
      text.release();
    };
    this.keys.set(identity, entry);
    this.keyByIndex.set(index, identity);
    this.maximum = index;
    return index;
  }

  async stageKeyIndex(
    value: ShellValue,
    owner: ArrayOwner,
    signal: AbortSignal,
    nextMaximum = this.maximum,
  ): Promise<{
    index: ArrayIndex;
    pendingKey?: {
      identity: string;
      index: ArrayIndex;
      text: OwnedText;
      admission: Admission;
    };
  }> {
    const identity = await this.keyIdentity(value, owner, signal);
    const existing = this.keys.get(identity);
    if (existing) return { index: existing.index };
    const index = arrayIndexValue(BigInt(nextMaximum) + 1n);
    const admission = this.owner.reserve({ metadata: 128 + identity.length * 2, work: 8 });
    let text: OwnedText;
    try { text = await valueToken(this.owner, value, signal); }
    catch (error) { admission.release(); throw error; }
    return { index, pendingKey: { identity, index, text, admission } };
  }

  resolveOrInsertKeySync(identity: string, keyValue: ShellValue, keyByteLen: number): ArrayIndex {
    const existing = this.keys.get(identity);
    if (existing) return existing.index;
    const index = arrayIndexValue(BigInt(this.maximum) + 1n);
    const admission = this.owner.reserve({ metadata: 128 + identity.length * 2, work: 8 });
    let text: OwnedText;
    try {
      this.owner.chargeWork(keyByteLen);
      const metadata = 32 + (typeof keyValue === "string" ? 0 : shellValueRetainedBytes(keyValue) - keyByteLen);
      text = new OwnedText(keyValue, keyByteLen, this.owner.reserve({ payload: keyByteLen, metadata, work: 4 }));
    } catch (error) {
      admission.release();
      throw error;
    }
    this.commitStagedKey({ identity, index, text, admission });
    return index;
  }

  commitStagedKey(pending: {
    identity: string;
    index: ArrayIndex;
    text: OwnedText;
    admission: Admission;
  }): void {
    const { identity, index, text, admission } = pending;
    const entry = { index, text, admission };
    admission.cleanup = () => {
      if (this.keys.get(identity) === entry) { this.keys.delete(identity); this.keyByIndex.delete(index); }
      text.release();
    };
    this.keys.set(identity, entry);
    this.keyByIndex.set(index, identity);
    if (index > this.maximum) this.maximum = index;
  }

  remove(index: ArrayIndex): void {
    this.loopSnapshot?.admission.release();
    this.orderedIndices?.admission.release();
    this._denseSlots = undefined;
    this._denseKeyPrefix = undefined;
    delete this._denseBytes;
    this.values.get(index)?.slot.release();
    const identity = this.keyByIndex.get(index);
    if (identity !== undefined) this.keys.get(identity)?.admission.release();
  }

  get(index: ArrayIndex): string | undefined {
    const value = this.getValue(index);
    return value === undefined ? undefined : shellValueText(value);
  }

  getValue(index: ArrayIndex): ShellValue | undefined { return this.values.get(index)?.text?.shellValue; }

  retain(): this {
    this.owner.assertOpen();
    if (!this.references) throw new ArrayFailure("binding ownership is released");
    if (this.references === Number.MAX_SAFE_INTEGER) throw new ArrayFailure("reference capacity is not representable");
    this.references++;
    return this;
  }

  release(): Promise<void> | undefined {
    if (!this.references) return this.owner.completion;
    if (--this.references === 0) return this.owner.close();
    return undefined;
  }

  insert(index: ArrayIndex, text: OwnedText | undefined, preallocatedSlot?: Admission): void {
    this.loopSnapshot?.admission.release();
    this.orderedIndices?.admission.release();
    this._denseSlots = undefined;
    this._denseKeyPrefix = undefined;
    delete this._denseBytes;
    if (text && (!text.references || text.admission.released)) throw new ArrayFailure("cell ownership is released");
    const slot = preallocatedSlot ?? this.owner.reserve({ slots: 1, metadata: 32, work: 5 });
    try { if (text) this.owner.share(text.admission); }
    catch (error) { slot.release(); throw error; }
    const previous = this.values.get(index);
    const element = { text, slot };
    slot.cleanup = () => {
      if (this.values.get(index) === element) this.values.delete(index);
      text?.release();
    };
    this.values.set(index, element);
    this.assigned = true;
    if (index > this.maximum) this.maximum = index;
    previous?.slot.release();
  }

  async copy(signal: AbortSignal): Promise<IndexedBinding> {
    signal.throwIfAborted();
    this.owner.assertOpen();
    this.retain();
    let copy: IndexedBinding | undefined;
    try {
      copy = IndexedBinding.create(this.owner.parent!, this.associative);
      copy.assigned = this.assigned;
      const keyCopy = copy;
      for (const [identity, entry] of this.keys) {
        const admission = copy.owner.reserve({ metadata: 128 + identity.length * 2, work: identity.length + 8 });
        copy.owner.share(entry.text.admission);
        const text = entry.text.retain();
        const cloned = { index: entry.index, text, admission };
        admission.cleanup = () => { if (keyCopy.keys.get(identity) === cloned) { keyCopy.keys.delete(identity); keyCopy.keyByIndex.delete(entry.index); } text.release(); };
        copy.keys.set(identity, cloned); copy.keyByIndex.set(entry.index, identity);
        { const p = copy.owner.ledger.checkpoint(signal, identity.length + 8); if (p) await p; }
      }
      for (const [index, element] of this.values) {
        copy.owner.chargeWork(2);
        const text = element.text?.retain();
        try { copy.insert(index, text); }
        catch (error) { text?.release(); throw error; }
        await copy.owner.ledger.checkpoint(signal, 2);
      }
      signal.throwIfAborted();
      return copy;
    } catch (error) { await copy?.release(); throw error; }
    finally { await this.release(); }
  }

  async loopValues(owner: ArrayOwner, signal: AbortSignal): Promise<{ values: readonly ShellValue[]; bytes: number }> {
    signal.throwIfAborted();
    this.owner.assertOpen();
    if (!this.loopSnapshot) {
      const indices = await this.indices(owner, signal);
      const admission = this.owner.reserve({ metadata: exactSum(64, indices.length * 32), allocatedSlots: indices.length, work: 3 });
      try {
        const values: ShellValue[] = [];
        let bytes = 0;
        let metadata = exactSum(64, indices.length * 32);
        for (const index of indices) {
          const text = this.values.get(index)?.text;
          if (text) {
            values.push(text.shellValue);
            bytes = exactSum(bytes, text.bytes);
            if (typeof text.shellValue !== "string") metadata = exactSum(metadata, shellValueRetainedBytes(text.shellValue) - text.bytes);
          }
          owner.chargeWork(4);
          const pending = owner.ledger.checkpoint(signal);
          if (pending) await pending;
        }
        this.loopSnapshot = { values, bytes, metadata, admission };
        admission.cleanup = () => { this.loopSnapshot = undefined; };
      } catch (error) { admission.release(); throw error; }
    }
    const snapshot = this.loopSnapshot;
    // The loop owns its entry values even if its body replaces or clears the binding.
    owner.reserve({ payload: snapshot.bytes, metadata: snapshot.metadata, work: 4 });
    return snapshot;
  }

  async indices(owner: ArrayOwner, signal: AbortSignal): Promise<readonly ArrayIndex[]> {
    signal.throwIfAborted();
    this.owner.assertOpen();
    owner.chargeWork(1);
    { const p = owner.ledger.checkpoint(signal); if (p) await p; }
    if (this.orderedIndices?.version === this.version) return this.orderedIndices.indices;
    this.orderedIndices?.admission.release();
    const size = this.values.size;
    const retained = this.owner.reserve({ metadata: exactSum(64, size * 32), allocatedSlots: size, work: size * 2 + 3 });
    let temporary: Admission | undefined;
    try {
      temporary = owner.reserve({ metadata: exactSum(64, size * 32), allocatedSlots: size, work: size * 2 + 3 });
      let indices: ArrayIndex[] = [];
      let scratch: ArrayIndex[] = [];
      for (const index of this.values.keys()) {
        indices.push(index);
        { const p = owner.ledger.checkpoint(signal); if (p) await p; }
      }
      for (let width = 1; width < size; width *= 2) {
        for (let start = 0; start < size; start += width * 2) {
          let left = start;
          let right = Math.min(size, start + width);
          const leftEnd = right;
          const rightEnd = Math.min(size, start + width * 2);
          for (let destination = start; destination < rightEnd; destination++) {
            owner.chargeWork(2);
            scratch[destination] = left < leftEnd && (right >= rightEnd || indices[left]! <= indices[right]!) ? indices[left++]! : indices[right++]!;
            { const p = owner.ledger.checkpoint(signal, 2); if (p) await p; }
          }
        }
        const swap = indices;
        indices = scratch;
        scratch = swap;
      }
      this.orderedIndices = { indices, version: this.version, admission: retained };
      retained.cleanup = () => { this.orderedIndices = undefined; };
      return indices;
    } catch (error) { retained.release(); throw error; }
    finally { temporary?.release(); }
  }
}

interface Watch {
  generation: number;
  version: number;
  observers: number;
  typedVersion: number;
  readonly admission: Admission;
  readonly name: OwnedText;
}

export class BindingWatch {
  #closed = false;
  readonly generation: number;
  readonly version: number;
  readonly typedVersion: number;

  constructor(readonly store: BindingStore, readonly name: string, readonly watch: Watch, readonly admission: Admission) {
    this.generation = watch.generation;
    this.version = watch.version;
    this.typedVersion = watch.typedVersion;
  }

  valid(): boolean { return this.watch.generation === this.generation && this.watch.version === this.version; }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.store.retire(this.name, this.watch);
    this.admission.release();
  }
}

interface NamedBinding {
  binding: IndexedBinding;
  // Retained across assignment and local restoration; renewed after unset.
  identity: number;
  readonly name: OwnedText;
  readonly admission: Admission;
}

export interface PreparedBinding {
  readonly binding: IndexedBinding;
  readonly tickets: Tickets;
  validate(): void;
  publish(): Promise<void> | undefined;
  close(): Promise<void>;
}

// Forks share the name order and inherit records until either side accesses a
// binding. Retaining that binding before returning it keeps the existing
// reference-counted mutation paths safe without enrolling untouched names.
class BindingTable extends Map<string, NamedBinding> {
  private names: Set<string> | undefined;
  private sharedNames = false;
  private source: BindingTable | undefined;
  private readonly children = new Set<BindingTable>();
  private closed = false;

  constructor(private readonly store: BindingStore) { super(); }

  inherit(source: BindingTable): void {
    this.names = source.names ??= new Set(source.keys());
    this.sharedNames = source.sharedNames = true;
    this.source = source;
    source.children.add(this);
  }

  override get size(): number { return this.names?.size ?? super.size; }
  override has(name: string): boolean { return this.names?.has(name) ?? super.has(name); }
  override keys(): MapIterator<string> { return this.names?.keys() ?? super.keys(); }

  override get(name: string): NamedBinding | undefined {
    if (!this.has(name)) return undefined;
    let entry = super.get(name);
    if (!entry) {
      this.source!.get(name);
      entry = super.get(name)!;
    }
    for (const child of this.children) {
      if (!child.has(name) || Map.prototype.has.call(child, name)) continue;
      const owner = child.store.owner;
      owner.chargeWork(name.length);
      const token = new OwnedText(name, entry.name.bytes, owner.reserve({ payload: entry.name.bytes, metadata: 32, work: 4 }));
      let admission: Admission | undefined;
      try {
        admission = owner.reserve({ slots: 1, metadata: 32, work: 5 });
        const retained = { binding: entry.binding.retain(), identity: entry.identity, name: token, admission };
        admission.cleanup = () => {
          if (!child.owns(name, retained)) return;
          child.delete(name);
          retained.name.release();
          void retained.binding.release();
        };
        Map.prototype.set.call(child, name, retained);
      } catch (error) { admission?.release(); token.release(); throw error; }
    }
    return entry;
  }

  owns(name: string, entry: NamedBinding): boolean { return super.get(name) === entry; }

  override set(name: string, entry: NamedBinding): this {
    this.get(name);
    if (this.names && !this.names.has(name)) {
      if (this.sharedNames) { this.names = new Set(this.names); this.sharedNames = false; }
      this.names.add(name);
    }
    return super.set(name, entry);
  }

  override delete(name: string): boolean {
    const existed = this.has(name);
    this.get(name);
    if (existed && this.names) {
      if (this.sharedNames) { this.names = new Set(this.names); this.sharedNames = false; }
      this.names.delete(name);
    }
    super.delete(name);
    return existed;
  }

  override *entries(): MapIterator<[string, NamedBinding]> {
    for (const name of this.keys()) yield [name, this.get(name)!];
  }
  override *values(): MapIterator<NamedBinding> {
    for (const name of this.keys()) yield this.get(name)!;
  }
  override [Symbol.iterator](): MapIterator<[string, NamedBinding]> { return this.entries(); }
  override forEach(callback: (value: NamedBinding, key: string, map: Map<string, NamedBinding>) => void, thisArg?: unknown): void {
    for (const [name, entry] of this) callback.call(thisArg, entry, name, this);
  }

  close(): void {
    this.closed = true;
    // A nested snapshot can outlive its source monitor. Keep the source's
    // records until the last dependent closes; closing a fork visits only its
    // materialized entries, never the inherited table.
    if (this.children.size) return;
    const source = this.source;
    this.source = undefined;
    this.names = undefined;
    for (const name of super.keys()) void this.store.remove(name, { generation: 0, version: 0, epoch: 0 });
    for (const name of this.store.recycledBindings.keys()) this.store.releaseRecycled(name);
    this.store.header?.release();
    this.store.header = undefined;
    source?.children.delete(this);
    if (source && !source.source && !source.children.size) {
      source.names = undefined;
      source.sharedNames = false;
    }
    if (source?.closed) source.close();
  }
}

export class BindingStore {
  readonly bindings = new BindingTable(this);
  readonly watches = new Map<string, Watch>();
  epoch = 0;

  private constructor(public owner: ArrayOwner, public header: Admission | undefined) {}

  static create(parent: ArrayOwner): BindingStore {
    return new BindingStore(parent, parent.reserve({ metadata: 192, work: 10 }));
  }

  get(name: string): IndexedBinding | undefined { return this.bindings.get(name)?.binding; }

  async prepare(name: string, signal: AbortSignal, copy = true): Promise<PreparedBinding> {
    signal.throwIfAborted();
    const owner = this.owner;
    const operation = ArrayOwner.create(owner.ledger, owner);
    let holding: Admission | undefined;
    let binding: IndexedBinding | undefined;
    let retirement: Promise<void> | undefined;
    let published = false;
    let closed = false;
    let completion: Promise<void> | undefined;
    const close = (): Promise<void> => {
      if (completion) return completion;
      closed = true;
      completion = (async () => {
        try { if (published) await retirement; else await binding?.release(); }
        finally {
          try { await operation.close(); }
          finally { holding?.release(); }
        }
      })();
      return completion;
    };
    try {
      holding = owner.hold();
      operation.reserve({ metadata: 192, work: 12 });
      const watch = await this.watch(name, operation, signal);
      const tickets = operation.adopt(this.tickets(name));
      const previous = this.get(name);
      binding = copy && previous ? await previous.copy(signal) : IndexedBinding.create(owner);
      const staged = binding;
      const prepared = await this.prepareName(name, operation, signal);
      const validate = (): void => {
        signal.throwIfAborted();
        if (closed || published) throw new ArrayFailure("binding publication is closed");
        owner.assertOpen();
        staged.owner.assertOpen();
        if (this.owner !== owner || !watch.valid()) throw new ArrayFailure("binding changed during preparation");
      };
      validate();
      return Object.freeze({
        binding: staged,
        tickets,
        validate,
        publish: (): Promise<void> | undefined => {
          validate();
          retirement = this.publish(name, staged, tickets, prepared);
          published = true;
          return retirement;
        },
        close,
      });
    } catch (error) { await close(); throw error; }
  }

  async watch(name: string, operation: ArrayOwner, signal: AbortSignal, owner = this.owner): Promise<BindingWatch> {
    let watch = this.watches.get(name);
    const observer = operation.reserve({ metadata: 64, work: 5 });
    if (!watch) {
      signal.throwIfAborted();
      owner.chargeWork(name.length);
      const bytes = shellValueByteLength(name);
      const token = new OwnedText(name, bytes, owner.reserve({ metadata: 32, payload: bytes, work: 4 }));
      try {
        const admission = owner.reserve({ slots: 1, metadata: 96, generation: true, version: true, work: 9 });
        watch = { generation: admission.generation, version: admission.version, typedVersion: 0, observers: 0, admission, name: token };
        this.watches.set(name, watch);
      } catch (error) { token.release(); throw error; }
    }
    if (watch.observers === Number.MAX_SAFE_INTEGER) throw new ArrayFailure("observer capacity is not representable");
    watch.observers++;
    const result = new BindingWatch(this, name, watch, observer);
    observer.cleanup = () => result.close();
    const pending = operation.ledger.checkpoint(signal, name.length);
    if (pending) await pending;
    return result;
  }

  retire(name: string, watch: Watch): void {
    if (--watch.observers !== 0) return;
    this.watches.delete(name);
    watch.admission.release();
    watch.name.release();
  }

  tickets(name?: string): Admission {
    const guarded = name !== undefined && (this.bindings.has(name) || this.watches.has(name));
    return this.owner.reserve({ generation: guarded, version: guarded, epoch: true, work: 5 });
  }

  changed(tickets: Tickets, name?: string): void {
    this.epoch = tickets.epoch;
    if (name !== undefined) {
      const watch = this.watches.get(name);
      if (watch) { watch.generation = tickets.generation; watch.version = tickets.version; }
      const binding = this.get(name);
      if (binding) { binding.generation = tickets.generation; binding.version = tickets.version; }
    }
  }

  async prepareName(name: string, operation: ArrayOwner, signal: AbortSignal): Promise<{ readonly name: OwnedText; readonly admission: Admission } | undefined> {
    if (this.bindings.has(name)) return undefined;
    const token = await textToken(operation, name, signal);
    try {
      const admission = operation.reserve({ slots: 1, metadata: 32, work: 5 });
      return { name: token, admission };
    } catch (error) { token.release(); throw error; }
  }

  prepareExistingName(name: string, bytes: number, operation: ArrayOwner, signal: AbortSignal): { readonly name: OwnedText; readonly admission: Admission } | undefined {
    if (this.bindings.has(name)) return undefined;
    signal.throwIfAborted();
    operation.assertOpen();
    operation.chargeWork(name.length);
    const token = new OwnedText(name, bytes, operation.reserve({ payload: bytes, metadata: 32, work: 4 }));
    try {
      const admission = operation.reserve({ slots: 1, metadata: 32, work: 5 });
      return { name: token, admission };
    } catch (error) { token.release(); throw error; }
  }

  recycledBindings = new Map<string, NamedBinding>();

  releaseRecycled(name: string): void {
    const rec = (this.recycledBindings ??= new Map()).get(name);
    if (!rec) return;
    (this.recycledBindings ??= new Map()).delete(name);
    rec.admission.release();
    rec.name.release();
    void rec.binding.release();
  }

  stashRecycled(name: string, tickets: Tickets): void {
    const previous = this.bindings.get(name);
    this.bindings.delete(name);
    this.changed(tickets, name);
    if (!previous) return;
    if (previous.binding.references === 1 && (previous.binding.values.size <= 32 || (this.owner.ledger.bytes === Infinity && this.owner.ledger.fields === Infinity && previous.binding.values.size <= 4096)) && (this.recycledBindings ??= new Map()).size < 16) {
      this.releaseRecycled(name);
      if (this.owner.ledger.bytes === Infinity && this.owner.ledger.fields === Infinity) {
        previous.binding.softClearForReuse();
      }
      (this.recycledBindings ??= new Map()).set(name, previous);
      return;
    }
    previous.admission.release();
    previous.name.release();
    void previous.binding.release();
  }

  takeRecycled(name: string, associative: boolean, tickets: Tickets): IndexedBinding | undefined {
    const rec = (this.recycledBindings ??= new Map()).get(name);
    if (!rec) return undefined;
    (this.recycledBindings ??= new Map()).delete(name);
    if (rec.binding.associative !== associative || rec.binding.references !== 1) {
      rec.admission.release();
      rec.name.release();
      void rec.binding.release();
      return undefined;
    }
    // A recycled binding belongs to an unset variable; only its storage is reusable.
    if (rec.binding.values.size > 0) {
      if (this.owner.ledger.bytes === Infinity && this.owner.ledger.fields === Infinity) {
        rec.binding.softClearForReuse();
      } else {
        for (const k of rec.binding.values.keys()) rec.binding.remove(k);
      }
    }
    rec.binding.maximum = -1;
    rec.binding.assigned = false;
    rec.identity = tickets.generation;
    this.bindings.set(name, rec);
    this.changed(tickets, name);
    return rec.binding;
  }

  publish(name: string, binding: IndexedBinding, tickets: Tickets, prepared?: { readonly name: OwnedText; readonly admission: Admission; readonly identity?: number | undefined }, restoring = false, owner = this.owner): Promise<void> | undefined {
    this.releaseRecycled(name);
    const previous = this.bindings.get(name);
    const displaced = previous?.binding;
    if (previous) {
      previous.binding = binding;
      if (restoring && prepared?.identity !== undefined) previous.identity = prepared.identity;
    }
    else {
      if (!prepared) throw new Error("Missing indexed-array name admission");
      owner.adopt(prepared.name.admission, restoring);
      owner.adopt(prepared.admission, restoring);
      const entry = { binding, identity: restoring ? prepared.identity ?? tickets.generation : tickets.generation, name: prepared.name, admission: prepared.admission };
      prepared.admission.cleanup = () => {
        if (this.bindings.owns(name, entry)) {
          this.bindings.delete(name);
        } else if ((this.recycledBindings ??= new Map()).get(name) === entry) {
          (this.recycledBindings ??= new Map()).delete(name);
        } else {
          return;
        }
        entry.name.release();
        void entry.binding.release();
      };
      this.bindings.set(name, entry);
    }
    this.changed(tickets, name);
    const watch = this.watches.get(name);
    if (watch) watch.typedVersion = tickets.version;
    return displaced?.release();
  }

  revise(name: string, binding: IndexedBinding, tickets: Tickets): void {
    if (this.get(name) !== binding) throw new ArrayFailure("binding identity changed before revision");
    this.changed(tickets, name);
    const watch = this.watches.get(name);
    if (watch) watch.typedVersion = tickets.version;
  }

  remove(name: string, tickets: Tickets): Promise<void> | undefined {
    this.releaseRecycled(name);
    const previous = this.bindings.get(name);
    this.bindings.delete(name);
    this.changed(tickets, name);
    if (!previous) return undefined;
    previous.admission.release();
    previous.name.release();
    return previous.binding.release();
  }
}
