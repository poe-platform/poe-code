import {loadWasm} from "#checksum-wasm";

export type HashAlgorithm = "md5" | "sha1" | "sha224" | "sha256" | "sha384" | "sha512" | "sm3" | "blake2b" | "sha3";
export type ChecksumAlgorithm = HashAlgorithm | "crc" | "crc32b" | "bsd" | "sysv";
type HmacAlgorithm = "md5" | "sha1" | "sha256" | "sha384" | "sha512";
interface Exports {
  memory: WebAssembly.Memory;
  checksum_buffer(): number;
  checksum_create(length: number, bits: number): number;
  checksum_output_size(pointer: number): number;
  checksum_block_size(pointer: number): number;
  checksum_key(pointer: number, length: number): void;
  checksum_update(pointer: number, length: number): void;
  checksum_clone(pointer: number): number;
  checksum_finish(pointer: number): void;
  checksum_derive(pointer: number, salted: number, iterations: number, index: number): void;
  checksum_destroy(pointer: number): void;
}
let wasm: Exports | undefined;
const encoder = /* @__PURE__ */ new TextEncoder();
const cleanup = /* @__PURE__ */ new FinalizationRegistry<number>(pointer => wasm!.checksum_destroy(pointer));

export class RustHash {
  readonly outputLen: number;
  readonly blockLen: number;
  readonly canXOF = false;
  #pointer: number;
  readonly #runtime: Exports;

  constructor(private readonly algorithm: ChecksumAlgorithm, private readonly bits = 512, key?: Uint8Array) {
    if ((algorithm === "blake2b" || algorithm === "sha3") && (!Number.isSafeInteger(bits) || bits < 0 || bits > 512)) throw new RangeError("Invalid digest length");
    wasm ??= new WebAssembly.Instance(loadWasm()).exports as unknown as Exports;
    this.#runtime = wasm;
    const name = encoder.encode(algorithm);
    if (name.length > 16) throw new Error("Unsupported checksum algorithm");
    new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), name.length).set(name);
    this.#pointer = wasm.checksum_create(name.length, bits);
    if (!this.#pointer) throw new Error("Unsupported checksum algorithm or digest length");
    this.outputLen = wasm.checksum_output_size(this.#pointer);
    this.blockLen = wasm.checksum_block_size(this.#pointer);
    cleanup.register(this, this.#pointer, this);
    if (key !== undefined) {
      let normalized: Uint8Array | undefined;
      try {
        if (!ArrayBuffer.isView(key) || Object.prototype.toString.call(key) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
        if (key.length > this.blockLen) {
          const hash = new RustHash(algorithm, bits);
          try { normalized = hash.update(key).digest(); }
          finally { hash.destroy(); }
        }
        const bytes = normalized ?? key;
        new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), bytes.length).set(bytes);
        wasm.checksum_key(this.#pointer, bytes.length);
      } catch (error) {
        this.destroy();
        throw error;
      } finally { normalized?.fill(0); }
    }
  }

  update(bytes: Uint8Array): this {
    if (!this.#pointer) throw new Error("Hash has been finalized or destroyed");
    if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    const wasm = this.#runtime;
    const buffer = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536);
    for (let offset = 0; offset < bytes.length; offset += buffer.length) {
      const part = bytes.subarray(offset, offset + buffer.length);
      buffer.set(part);
      wasm.checksum_update(this.#pointer, part.length);
    }
    return this;
  }

  digestInto(output: Uint8Array): void {
    if (!this.#pointer) throw new Error("Hash has been finalized or destroyed");
    if (!ArrayBuffer.isView(output) || Object.prototype.toString.call(output) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    if (output.length < this.outputLen) throw new RangeError("Digest output buffer is too small");
    const wasm = this.#runtime;
    try {
      wasm.checksum_finish(this.#pointer);
      const bytes = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), this.outputLen);
      output.set(bytes);
      bytes.fill(0);
    } finally { this.destroy(); }
  }

  digest(): Uint8Array<ArrayBuffer> {
    const output = new Uint8Array(this.outputLen);
    this.digestInto(output);
    return output;
  }

  destroy(): void {
    if (this.#pointer) {
      cleanup.unregister(this);
      this.#runtime.checksum_destroy(this.#pointer);
      this.#pointer = 0;
    }
  }

  _cloneInto(to?: RustHash): RustHash {
    if (to === this) return this;
    if (to && (to.algorithm !== this.algorithm || to.bits !== this.bits)) throw new Error("Cannot clone into a different hash algorithm");
    const copy = to ?? new RustHash(this.algorithm, this.bits);
    copy.destroy();
    if (this.#pointer) {
      copy.#pointer = this.#runtime.checksum_clone(this.#pointer);
      cleanup.register(copy, copy.#pointer, copy);
    }
    return copy;
  }

  clone(): RustHash { return this._cloneInto(); }

  static pbkdf2(algorithm: HmacAlgorithm, password: Uint8Array, salt: Uint8Array, iterations: number, length: number): Uint8Array<ArrayBuffer> {
    if (!Number.isSafeInteger(iterations) || iterations < 1 || iterations > 0xffffffff) throw new RangeError("Invalid PBKDF2 iteration count");
    if (!Number.isSafeInteger(length) || length < 0 || length > 0xffffffff) throw new RangeError("Invalid PBKDF2 output length");
    const hash = createHmac(algorithm, password);
    let salted: RustHash | undefined;
    try {
      salted = hash.clone();
      salted.update(salt);
      const output = new Uint8Array(length), wasm = hash.#runtime;
      for (let offset = 0, block = 1; offset < length; offset += hash.outputLen, block++) {
        wasm.checksum_derive(hash.#pointer, salted.#pointer, iterations, block);
        const bytes = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), hash.outputLen);
        output.set(bytes.subarray(0, Math.min(bytes.length, length - offset)), offset);
        bytes.fill(0);
      }
      return output;
    } finally { salted?.destroy(); hash.destroy(); }
  }
}

export function createHmac(algorithm: HmacAlgorithm, key: Uint8Array): RustHash {
  if (key === undefined) throw new TypeError("Expected Uint8Array");
  return new RustHash(algorithm, 512, key);
}

export function hmac(algorithm: HmacAlgorithm, key: Uint8Array, input: Uint8Array): Uint8Array<ArrayBuffer> {
  const hash = createHmac(algorithm, key);
  try { return hash.update(input).digest(); }
  finally { hash.destroy(); }
}

export function createHasher(algorithm: HashAlgorithm) {
  const initial = new RustHash(algorithm);
  const {outputLen, blockLen} = initial;
  initial.destroy();
  return Object.assign((bytes: Uint8Array, _options?: undefined) => {
    const hash = new RustHash(algorithm);
    try { return hash.update(bytes).digest(); }
    finally { hash.destroy(); }
  }, {outputLen, blockLen, canXOF: false, create: (_options?: undefined) => new RustHash(algorithm)});
}
