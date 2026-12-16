import {loadWasm} from "#gpg-wasm";
import {canonicalText} from "./signed-text.js";
import {PublicDiagnostic} from "safe-bash-contracts/diagnostics";

interface Exports {
  memory: WebAssembly.Memory;
  gpg_create(): number;
  gpg_allocate(request: number, field: number, length: number): number;
  gpg_data(request: number, field: number): number;
  gpg_length(request: number, field: number): number;
  gpg_value(request: number, field: number): number;
  gpg_signature_info(request: number): boolean;
  gpg_prepare(request: number, kind: number, time: number, verify: boolean): boolean;
  gpg_update(request: number, length: number): void;
  gpg_sign(request: number, kind: number, time: number): boolean;
  gpg_certify(request: number, time: number): boolean;
  gpg_read_certificate(request: number, offset: number): number;
  gpg_verify(request: number): boolean;
  gpg_attach(request: number, time: number): boolean;
  gpg_read_message(request: number, limit: number): boolean;
  gpg_merge_certificates(request: number): boolean;
  gpg_read_signer(request: number, index: number): boolean;
  gpg_signature_length(request: number, offset: number): number;
  gpg_add_encryption(request: number, time: number): boolean;
  gpg_encrypt(request: number, time: number): boolean;
  gpg_decrypt(request: number, limit: number): boolean;
  gpg_import_secret(request: number): boolean;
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

export async function sign(kind: number, fp: Uint8Array, time: number, seed: Uint8Array, payload: Uint8Array, publicKey?: Uint8Array) {
  const entropy = publicKey ? crypto.getRandomValues(new Uint8Array(32)) : new Uint8Array();
  try { return withRequest([fp, seed, publicKey ?? new Uint8Array(), new Uint8Array(), new Uint8Array(), entropy], (wasm, pointer) => {
    if (!wasm.gpg_prepare(pointer, kind, time, false)) throw invalid();
    hashPayload(wasm, pointer, kind === 1 ? canonicalText(payload) : payload);
    if (!wasm.gpg_sign(pointer, kind, time)) throw invalid();
    return output(wasm, pointer, 4);
  }); } finally { entropy.fill(0); }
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
      const signers = [];
      for (let index = 0; wasm.gpg_read_signer(pointer, index); index++) {
        signers.push({publicKey: output(wasm, pointer, 6), fp: output(wasm, pointer, 7),
          created: wasm.gpg_value(pointer, 6), expires: wasm.gpg_value(pointer, 7) || undefined,
          revoked: Boolean(wasm.gpg_value(pointer, 8)), hashAlgorithm: wasm.gpg_value(pointer, 9)});
      }
      const encodedUids = output(wasm, pointer, 8), uids = [];
      const view = new DataView(encodedUids.buffer);
      for (let at = 0; at < encodedUids.length;) {
        const length = view.getUint32(at); at += 4;
        uids.push(new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(encodedUids.subarray(at, at + length)));
        at += length;
      }
      certs.push({
        signers, uids, algorithm: wasm.gpg_value(pointer, 3), bits: wasm.gpg_value(pointer, 4),
        revoked: Boolean(wasm.gpg_value(pointer, 5)),
        uid: new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(output(wasm, pointer, 3)),
        publicKey: output(wasm, pointer, 1), fp: output(wasm, pointer, 2),
        created: wasm.gpg_value(pointer, 0), certified: wasm.gpg_value(pointer, 1),
        expires: wasm.gpg_value(pointer, 2) || undefined, bytes: output(wasm, pointer, 4),
        encryptionFingerprint: output(wasm, pointer, 5),
      });
      at += consumed;
    }
    if (!certs.length) throw invalid();
    return certs;
  });
}

export function addEncryptionKey(certificate: Uint8Array, seed: Uint8Array, secret: Uint8Array, time: number) {
  return withRequest([certificate, seed, secret], (wasm, pointer) => {
    if (!wasm.gpg_add_encryption(pointer, time)) throw invalid();
    return output(wasm, pointer, 4);
  });
}

export function encryptMessage(certificates: Uint8Array, payload: Uint8Array) {
  const random = crypto.getRandomValues(new Uint8Array(80));
  try {
    return withRequest([certificates, payload, random], (wasm, pointer) => {
      if (!wasm.gpg_encrypt(pointer, Math.floor(Date.now() / 1000))) throw new PublicDiagnostic("encryption failed: Unusable public key");
      return output(wasm, pointer, 4);
    });
  } finally { random.fill(0); }
}

export function decryptMessage(certificate: Uint8Array, secret: Uint8Array, payload: Uint8Array, limit: number) {
  return withRequest([certificate, secret, payload], (wasm, pointer) =>
    wasm.gpg_decrypt(pointer, Math.min(limit, 0xffffffff)) ? output(wasm, pointer, 4) : undefined);
}

export function importSecretKey(bytes: Uint8Array) {
  return withRequest([bytes], (wasm, pointer) => {
    if (!wasm.gpg_import_secret(pointer)) throw new PublicDiagnostic("invalid or unsupported secret key");
    const encoded = output(wasm, pointer, 8), signers = [];
    for (let at = 0; at < encoded.length;) {
      const fp = encoded.slice(at, at + 20); at += 20;
      const length = new DataView(encoded.buffer).getUint32(at); at += 4;
      signers.push({fp, secret: encoded.slice(at, at + length)}); at += length;
    }
    encoded.fill(0);
    return {certificate: output(wasm, pointer, 4), seed: output(wasm, pointer, 5), secret: output(wasm, pointer, 6), signers};
  });
}

export function signatureInfo(bytes: Uint8Array) {
  return withRequest([bytes], (wasm, pointer) => {
    if (!wasm.gpg_signature_info(pointer)) return undefined;
    return {keyId: output(wasm, pointer, 1), fingerprint: output(wasm, pointer, 2),
      time: wasm.gpg_value(pointer, 0), kind: wasm.gpg_value(pointer, 1),
      algorithm: wasm.gpg_value(pointer, 2), hashAlgorithm: wasm.gpg_value(pointer, 3)};
  });
}

export async function verifyMessage(bytes: Uint8Array, fp: Uint8Array, pub: Uint8Array, payload: Uint8Array) {
  try {
    return withRequest([fp, pub, bytes], (wasm, pointer) => {
      if (!wasm.gpg_prepare(pointer, 0, 0, true)) return undefined;
      const kind = wasm.gpg_value(pointer, 2);
      hashPayload(wasm, pointer, kind === 1 ? canonicalText(payload) : payload);
      return wasm.gpg_verify(pointer)
        ? {kind, time: wasm.gpg_value(pointer, 0), hashAlgorithm: wasm.gpg_value(pointer, 1), lifetime: undefined}
        : undefined;
    });
  } catch { return undefined; }
}

export function readSignatures(bytes: Uint8Array) {
  return withRequest([bytes], (wasm, pointer) => {
    const signatures = [];
    for (let at = 0; at < bytes.length;) {
      const length = wasm.gpg_signature_length(pointer, at);
      if (!length) throw new PublicDiagnostic("invalid signature packets");
      signatures.push(bytes.subarray(at, at + length));
      at += length;
    }
    if (!signatures.length) throw new PublicDiagnostic("no signature packets");
    return signatures;
  });
}

export function mergeCertificates(old: Uint8Array, incoming: Uint8Array) {
  return withRequest([old, incoming], (wasm, pointer) => {
    if (!wasm.gpg_merge_certificates(pointer)) return undefined;
    return output(wasm, pointer, 4);
  });
}

export function attachSignature(signature: Uint8Array, payload: Uint8Array, time: number) {
  return withRequest([signature, payload], (wasm, pointer) => {
    if (!wasm.gpg_attach(pointer, time)) throw new PublicDiagnostic("invalid signature packets");
    return output(wasm, pointer, 4);
  });
}

export function readSignedMessage(bytes: Uint8Array, limit: number) {
  return withRequest([bytes], (wasm, pointer) => {
    if (!wasm.gpg_read_message(pointer, Math.min(limit, 0xffffffff))) throw new PublicDiagnostic("invalid or unsupported signed message");
    return {signature: output(wasm, pointer, 4), payload: output(wasm, pointer, 5)};
  });
}
