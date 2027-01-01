import type { Budget } from "../interp/budget.js";
import {runResources} from "../interp/resources.js";
import { cloneSharedArrayBufferStorage, createSharedArrayBufferStorage, isSandboxSharedArrayBuffer, sharedArrayBufferStorage } from "../interp/shared-array-buffer.js";

export type SharedArrayBufferData<TReference> = {kind:"sharedarraybuffer"} & (
  {bytes:number[];maxByteLength?:number} | {block:TReference} |
  ({byteLength:number;maxByteLength?:number} & ({identity:string} | {blockIdentity:string}))
);

export function encodeSharedArrayBufferStorage<TReference>(
  value: SharedArrayBuffer, id: number, blocks: WeakMap<object,number>, reference: (id:number)=>TReference
): SharedArrayBufferData<TReference> {
  const storage = sharedArrayBufferStorage(value);
  const identify = runResources.getStore()?.identifyHostReference;
  const identity = identify?.(value);
  const existing = blocks.get(storage.block);
  if (identity !== undefined) {
    if (existing === undefined) blocks.set(storage.block, id);
    return {kind:"sharedarraybuffer",identity,byteLength:storage.byteLength,
      ...(storage.growable ? {maxByteLength:storage.maxByteLength} : {})};
  }
  if (existing !== undefined) return {kind:"sharedarraybuffer",block:reference(existing)};
  blocks.set(storage.block,id);
  const blockIdentity = identify?.(storage.block);
  if (blockIdentity !== undefined) return {kind:"sharedarraybuffer",blockIdentity,byteLength:storage.byteLength,
    ...(storage.growable ? {maxByteLength:storage.maxByteLength} : {})};
  return {kind:"sharedarraybuffer",bytes:Array.from(new Uint8Array(value)),
    ...(storage.growable ? {maxByteLength:storage.maxByteLength} : {})};
}

export function validateSharedArrayBufferStorage(value:Record<string,unknown>,budget?:Budget):void {
  if (Object.hasOwn(value,"identity") || Object.hasOwn(value,"blockIdentity")) {
    const identity = value.identity ?? value.blockIdentity;
    if (value.kind !== "sharedarraybuffer" || typeof identity !== "string" || identity.length === 0 ||
        Object.hasOwn(value,"identity") && Object.hasOwn(value,"blockIdentity") ||
        !Number.isSafeInteger(value.byteLength) || Number(value.byteLength) < 0 ||
        Object.keys(value).some(key => !["kind","identity","blockIdentity","byteLength","maxByteLength","state"].includes(key)) ||
        Object.hasOwn(value,"maxByteLength") && (!Number.isSafeInteger(value.maxByteLength) || Number(value.maxByteLength) < Number(value.byteLength)))
      throw new TypeError("Invalid live SharedArrayBuffer storage.");
    return;
  }
  const inline = Object.hasOwn(value,"bytes");
  if (value.kind !== "sharedarraybuffer" || inline === Object.hasOwn(value,"block") ||
      Object.hasOwn(value,"detached")) throw new TypeError("Invalid shared backing storage.");
  if (!inline) {
    if (Object.hasOwn(value,"maxByteLength")) throw new TypeError("Shared references cannot redefine capacity.");
    return;
  }
  if (!Array.isArray(value.bytes)) throw new TypeError("Invalid shared buffer bytes.");
  for (const byte of value.bytes) {
    budget?.visitNode();
    if (!Number.isInteger(byte) || byte < 0 || byte > 255) throw new TypeError("Invalid shared buffer byte.");
  }
  const maximum = Object.hasOwn(value,"maxByteLength") ? value.maxByteLength : undefined;
  if (Object.hasOwn(value,"maxByteLength") &&
      (!Number.isSafeInteger(maximum) || (maximum as number) < value.bytes.length))
    throw new TypeError("Invalid shared buffer maximum length.");
}

export function decodeSharedArrayBufferStorage(
  value:Record<string,unknown>,resolve:(reference:unknown)=>unknown,budget:Budget
):SharedArrayBuffer {
  validateSharedArrayBufferStorage(value,budget);
  if (Array.isArray(value.bytes)) {
    const buffer=createSharedArrayBufferStorage(value.bytes.length,value.maxByteLength as number|undefined,budget);
    new Uint8Array(buffer).set(value.bytes);
    return buffer;
  }
  const target=resolve(value.block);
  if (!isSandboxSharedArrayBuffer(target)) throw new TypeError("Invalid shared backing reference.");
  budget.provisionDataUsage(1)();
  return cloneSharedArrayBufferStorage(target);
}
