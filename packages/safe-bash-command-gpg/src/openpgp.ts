import {loadWasm} from "#gpg-wasm";
import {PublicDiagnostic} from "safe-bash-contracts/diagnostics";

interface Exports {
  memory: WebAssembly.Memory;
  gpg_create(): number;
  gpg_allocate(request: number, field: number, length: number): number;
  gpg_data(request: number, field: number): number;
  gpg_length(request: number, field: number): number;
  gpg_value(request: number, field: number): number;
  gpg_prepare(request: number, kind: number, time: number, verify: boolean): boolean;
  gpg_update(request: number, length: number): void;
  gpg_sign(request: number, kind: number, time: number): boolean;
  gpg_certify(request: number, time: number): boolean;
  gpg_read_certificate(request: number, offset: number): number;
  gpg_verify(request: number): boolean;
  gpg_destroy(request: number): void;
}

const invalid = () => new PublicDiagnostic("invalid or unsupported public certificate");
let runtime: Exports | undefined;

function withRequest<T>(inputs: readonly Uint8Array[], run: (wasm: Exports, pointer: number) => T): T {
  const wasm = runtime ??= new WebAssembly.Instance(loadWasm()).exports as unknown as Exports;
  const pointer = wasm.gpg_create();
  try {
    for (const [field, bytes] of inputs.entries()) {
      if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]" || bytes.length > 0xffffffff) throw invalid();
      const at = wasm.gpg_allocate(pointer, field, bytes.length);
      new Uint8Array(wasm.memory.buffer, at, bytes.length).set(bytes);
    }
    return run(wasm, pointer);
  } finally { wasm.gpg_destroy(pointer); }
}

function output(wasm: Exports, pointer: number, field: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array(wasm.memory.buffer, wasm.gpg_data(pointer, field), wasm.gpg_length(pointer, field)).slice();
}

function hashPayload(wasm: Exports, pointer: number, payload: Uint8Array): void {
  if (!ArrayBuffer.isView(payload) || Object.prototype.toString.call(payload) !== "[object Uint8Array]") throw invalid();
  const size = Math.min(payload.length, 65536), at = wasm.gpg_allocate(pointer, 3, size);
  for (let offset = 0; offset < payload.length; offset += size) {
    const part = payload.subarray(offset, offset + size);
    new Uint8Array(wasm.memory.buffer, at, size).set(part);
    wasm.gpg_update(pointer, part.length);
  }
}

type Bytes = Uint8Array | readonly number[];
export function concat(...parts: Bytes[]) {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) { result.set(part, offset); offset += part.length; }
  return result;
}

export async function sign(kind: number, fp: Uint8Array, time: number, seed: Uint8Array, payload: Uint8Array) {
  return withRequest([fp, seed], (wasm, pointer) => {
    if (!wasm.gpg_prepare(pointer, kind, time, false)) throw invalid();
    hashPayload(wasm, pointer, payload);
    if (!wasm.gpg_sign(pointer, kind, time)) throw invalid();
    return output(wasm, pointer, 4);
  });
}

export async function certify(name: string, pub: Uint8Array, secret: Uint8Array, time: number) {
  return withRequest([new TextEncoder().encode(name), pub, secret], (wasm, pointer) => {
    if (!wasm.gpg_certify(pointer, time)) throw invalid();
    return {fp: output(wasm, pointer, 3), bytes: output(wasm, pointer, 4)};
  });
}

export async function readCertificates(bytes: Uint8Array) {
  return withRequest([bytes], (wasm, pointer) => {
    const certs = [];
    for (let at = 0; at < bytes.length;) {
      const consumed = wasm.gpg_read_certificate(pointer, at);
      if (!consumed) throw invalid();
      certs.push({
        uid: new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(output(wasm, pointer, 3)),
        publicKey: output(wasm, pointer, 1), fp: output(wasm, pointer, 2),
        created: wasm.gpg_value(pointer, 0), certified: wasm.gpg_value(pointer, 1),
        expires: wasm.gpg_value(pointer, 2) || undefined, bytes: output(wasm, pointer, 4),
      });
      at += consumed;
    }
    if (!certs.length) throw invalid();
    return certs;
  });
}

export async function verifyMessage(bytes: Uint8Array, fp: Uint8Array, pub: Uint8Array, payload: Uint8Array) {
  try {
    return withRequest([fp, pub, bytes], (wasm, pointer) => {
      if (!wasm.gpg_prepare(pointer, 0, 0, true)) return undefined;
      hashPayload(wasm, pointer, payload);
      return wasm.gpg_verify(pointer)
        ? {time: wasm.gpg_value(pointer, 0), hashAlgorithm: wasm.gpg_value(pointer, 1), lifetime: undefined}
        : undefined;
    });
  } catch { return undefined; }
}
