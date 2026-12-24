import {loadWasm} from "#openssl-wasm";

interface Exports {
  memory: WebAssembly.Memory;
  signature_create(key: number): number;
  base64_decode(request: number, noNewline: boolean): void;
  key_manage(request: number, generate: boolean, maxBits: number, maxIterations: number): number;
  key_normalize(request: number, publicKey: boolean): number;
  key_derive_legacy(request: number, length: number): number;
  cipher_init(request: number, decrypt: boolean): number;
  cipher_run(request: number): number;
  signature_parse(request: number, publicKey: boolean): number;
  signature_resize(request: number, message: number, signature: number): void;
  signature_data(request: number, field: number): number;
  signature_length(request: number): number;
  signature_run(request: number, digest: number, sign: boolean): number;
  signature_destroy(request: number): void;
  pkey_options(request: number, length: number): number;
  pkey_run(request: number, operation: number): number;
  certificate_extension(request: number): number;
  certificate_prepare(request: number, timestamp: number, days: number, digest: number, csr: boolean): number;
  certificate_issue(request: number, field: number): number;
  certificate_finish(request: number, ecdsa: boolean): number;
}

export class RustCertificate {
  private readonly runtime = loadRuntime();
  private pointer: number;

  constructor(publicKey: Uint8Array, subject: string, extensions: string[], timestamp: number, days: number, hash: string, csr: boolean) {
    const runtime = this.runtime;
    this.pointer = runtime.signature_create(publicKey.length);
    try {
      new Uint8Array(runtime.memory.buffer, runtime.signature_data(this.pointer, 0), publicKey.length).set(publicKey);
      for (const extension of extensions) {
        this.input(new TextEncoder().encode(extension));
        this.output(runtime.certificate_extension(this.pointer));
      }
      this.input(new TextEncoder().encode(subject));
      this.output(runtime.certificate_prepare(this.pointer, timestamp, days, ["SHA-1", "SHA-256", "SHA-384", "SHA-512"].indexOf(hash), csr));
    } catch (error) { this.close(); throw error; }
  }

  private input(bytes: Uint8Array): void {
    if (!this.pointer) throw new Error("Certificate is closed");
    const runtime = this.runtime;
    runtime.signature_resize(this.pointer, bytes.length, 0);
    new Uint8Array(runtime.memory.buffer, runtime.signature_data(this.pointer, 1), bytes.length).set(bytes);
  }

  private output(status: number): Uint8Array<ArrayBuffer> {
    const runtime = this.runtime;
    const bytes = new Uint8Array(runtime.memory.buffer, runtime.signature_data(this.pointer, 4), runtime.signature_length(this.pointer));
    if (status < 0) throw new Error(new TextDecoder().decode(bytes));
    return bytes.slice();
  }

  extensions(values: string[]): void {
    for (const extension of values) {
      this.input(new TextEncoder().encode(extension));
      this.output(this.runtime.certificate_extension(this.pointer));
    }
  }

  issue(field: number, bytes: Uint8Array): void {
    this.input(bytes);
    this.output(this.runtime.certificate_issue(this.pointer, field));
  }

  signingData(): Uint8Array<ArrayBuffer> {
    if (!this.pointer) throw new Error("Certificate is closed");
    return this.output(1);
  }

  finish(signature: Uint8Array, ecdsa: boolean): Uint8Array<ArrayBuffer> {
    this.input(signature);
    return this.output(this.runtime.certificate_finish(this.pointer, ecdsa));
  }

  close(): void {
    if (this.pointer) { this.runtime.signature_destroy(this.pointer); this.pointer = 0; }
  }
}
let wasm: Exports | undefined;

function loadRuntime(): Exports {
  return wasm ??= new WebAssembly.Instance(loadWasm(), {env: {
    random_bytes(pointer: number, length: number): number {
      try {
        crypto.getRandomValues(new Uint8Array(wasm!.memory.buffer, pointer, length));
        return 1;
      } catch { return 0; }
    },
  }}).exports as unknown as Exports;
}

export class RustSigningKey {
  private readonly runtime: Exports;
  private pointer: number;

  constructor(key: Uint8Array, publicKey: boolean) {
    this.runtime = loadRuntime();
    const runtime = this.runtime;
    this.pointer = runtime.signature_create(key.length);
    try {
      new Uint8Array(runtime.memory.buffer, runtime.signature_data(this.pointer, 0), key.length).set(key);
      if (runtime.signature_parse(this.pointer, publicKey) < 0) {
        throw new Error(new TextDecoder().decode(new Uint8Array(runtime.memory.buffer, runtime.signature_data(this.pointer, 4), runtime.signature_length(this.pointer))));
      }
    } catch (error) { this.close(); throw error; }
  }

  operation(operation: "sign" | "verify" | "encrypt" | "decrypt" | "verifyrecover" | "derive", input: Uint8Array, controls: readonly string[], signature?: Uint8Array): Uint8Array | boolean {
    if (!this.pointer) throw new Error("Signing key is closed");
    const runtime = this.runtime;
    const options = new TextEncoder().encode(controls.join("\n"));
    const pointer = runtime.pkey_options(this.pointer, options.length);
    new Uint8Array(runtime.memory.buffer, pointer, options.length).set(options);
    runtime.signature_resize(this.pointer, input.length, signature?.length ?? 0);
    for (const [field, bytes] of [input, signature].entries()) {
      if (bytes) new Uint8Array(runtime.memory.buffer, runtime.signature_data(this.pointer, field + 1), bytes.length).set(bytes);
    }
    const status = runtime.pkey_run(this.pointer, ["sign", "verify", "encrypt", "decrypt", "verifyrecover", "derive"].indexOf(operation));
    const output = new Uint8Array(runtime.memory.buffer, runtime.signature_data(this.pointer, 4), runtime.signature_length(this.pointer));
    if (status < 0) throw new Error(new TextDecoder().decode(output));
    return operation === "verify" ? status === 1 : output.slice();
  }

  execute(message: Uint8Array, digest: string): Uint8Array;
  execute(message: Uint8Array, digest: string, signature: Uint8Array): boolean;
  execute(message: Uint8Array, digest: string, signature?: Uint8Array): Uint8Array | boolean {
    if (!this.pointer) throw new Error("Signing key is closed");
    const runtime = this.runtime;
    runtime.signature_resize(this.pointer, message.length, signature?.length ?? 0);
    for (const [field, bytes] of [message, signature].entries()) {
      if (bytes) new Uint8Array(runtime.memory.buffer, runtime.signature_data(this.pointer, field + 1), bytes.length).set(bytes);
    }
    const status = runtime.signature_run(this.pointer, ["md5", "sha1", "sha256", "sha384", "sha512", "none"].indexOf(digest), !signature);
    const output = new Uint8Array(runtime.memory.buffer, runtime.signature_data(this.pointer, 4), runtime.signature_length(this.pointer));
    if (status < 0) throw new Error(new TextDecoder().decode(output));
    return signature ? status === 1 : output.slice();
  }

  close(): void {
    if (this.pointer) { this.runtime.signature_destroy(this.pointer); this.pointer = 0; }
  }
}

export function normalizeKey(bytes: Uint8Array, publicKey: boolean): {bytes: Uint8Array<ArrayBuffer>; algorithm: string} {
  const runtime = loadRuntime();
  const pointer = runtime.signature_create(bytes.length);
  try {
    new Uint8Array(runtime.memory.buffer, runtime.signature_data(pointer, 0), bytes.length).set(bytes);
    const algorithm = runtime.key_normalize(pointer, publicKey);
    const output = new Uint8Array(runtime.memory.buffer, runtime.signature_data(pointer, 4), runtime.signature_length(pointer));
    if (algorithm < 0) throw new Error(new TextDecoder().decode(output));
    return {bytes: output.slice(), algorithm: ["RSA", "P-256", "P-384", "P-521", "Ed25519"][algorithm]!};
  } finally { runtime.signature_destroy(pointer); }
}

export function unbase64(input: Uint8Array, noNewline: boolean): Uint8Array<ArrayBuffer> {
  const runtime = loadRuntime();
  const pointer = runtime.signature_create(input.length);
  try {
    new Uint8Array(runtime.memory.buffer, runtime.signature_data(pointer, 0), input.length).set(input);
    runtime.base64_decode(pointer, noNewline);
    return new Uint8Array(runtime.memory.buffer, runtime.signature_data(pointer, 4), runtime.signature_length(pointer)).slice();
  } finally { runtime.signature_destroy(pointer); }
}

export function deriveLegacyKey(password: Uint8Array, salt: Uint8Array, length: number, algorithm = "sha256"): Uint8Array<ArrayBuffer> {
  if (!Number.isSafeInteger(length) || length < 1 || length > 48) throw new RangeError("Unsupported legacy derivation size");
  const runtime = loadRuntime();
  const pointer = runtime.signature_create(password.length);
  try {
    new Uint8Array(runtime.memory.buffer, runtime.signature_data(pointer, 0), password.length).set(password);
    const name = new TextEncoder().encode(algorithm);
    runtime.signature_resize(pointer, salt.length, name.length);
    new Uint8Array(runtime.memory.buffer, runtime.signature_data(pointer, 2), name.length).set(name);
    new Uint8Array(runtime.memory.buffer, runtime.signature_data(pointer, 1), salt.length).set(salt);
    if (runtime.key_derive_legacy(pointer, length) < 0) throw new Error("unsupported derivation digest");
    return new Uint8Array(runtime.memory.buffer, runtime.signature_data(pointer, 4), length).slice();
  } finally { runtime.signature_destroy(pointer); }
}

export class RustCipher {
  private readonly runtime = loadRuntime();
  private pointer: number;

  constructor(name: string, key: Uint8Array, iv: Uint8Array, decrypt: boolean) {
    const runtime = this.runtime, algorithm = new TextEncoder().encode(name);
    this.pointer = runtime.signature_create(key.length);
    try {
      new Uint8Array(runtime.memory.buffer, runtime.signature_data(this.pointer, 0), key.length).set(key);
      runtime.signature_resize(this.pointer, iv.length, algorithm.length);
      new Uint8Array(runtime.memory.buffer, runtime.signature_data(this.pointer, 1), iv.length).set(iv);
      new Uint8Array(runtime.memory.buffer, runtime.signature_data(this.pointer, 2), algorithm.length).set(algorithm);
      this.output(runtime.cipher_init(this.pointer, decrypt));
    } catch (error) { this.destroy(); throw error; }
  }

  private output(status: number): Uint8Array<ArrayBuffer> {
    const runtime = this.runtime;
    const bytes = new Uint8Array(runtime.memory.buffer, runtime.signature_data(this.pointer, 4), runtime.signature_length(this.pointer));
    if (status < 0) throw new Error(new TextDecoder().decode(bytes));
    return bytes.slice();
  }

  transform(input: Uint8Array): Uint8Array<ArrayBuffer> {
    if (!this.pointer) throw new Error("Cipher has been destroyed");
    if (input.length > 65536) throw new RangeError("Cipher transfer exceeds 65536 bytes");
    const runtime = this.runtime;
    runtime.signature_resize(this.pointer, input.length, 0);
    new Uint8Array(runtime.memory.buffer, runtime.signature_data(this.pointer, 1), input.length).set(input);
    return this.output(runtime.cipher_run(this.pointer));
  }

  destroy(): void {
    if (this.pointer) { this.runtime.signature_destroy(this.pointer); this.pointer = 0; }
  }
}

export function manageKey(input: Uint8Array, options: string[], generate = false, maxBits = 0, maxIterations = 0): Uint8Array<ArrayBuffer> {
  const runtime = loadRuntime();
  const pointer = runtime.signature_create(input.length);
  try {
    new Uint8Array(runtime.memory.buffer, runtime.signature_data(pointer, 0), input.length).set(input);
    const args = new TextEncoder().encode(options.join("\n"));
    runtime.signature_resize(pointer, args.length, 0);
    new Uint8Array(runtime.memory.buffer, runtime.signature_data(pointer, 1), args.length).set(args);
    const status = runtime.key_manage(pointer, generate, maxBits, maxIterations);
    const output = new Uint8Array(runtime.memory.buffer, runtime.signature_data(pointer, 4), runtime.signature_length(pointer));
    if (status < 0) throw new Error(new TextDecoder().decode(output));
    return output.slice();
  } finally { runtime.signature_destroy(pointer); }
}
