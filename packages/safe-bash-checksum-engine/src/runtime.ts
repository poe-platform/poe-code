import {loadWasm} from "#checksum-wasm";

export interface Exports {
  memory: WebAssembly.Memory;
  checksum_buffer(): number;
  crypt_allocate(length: number): number;
  crypt_create(input: number, length: number, passwordLength: number, mode: number): number;
  crypt_release(input: number, length: number): void;
  crypt_create_formatted(input: number, length: number, passwordLength: number, mode: number, maxIterations: number): number;
  crypt_error_length(): number;
  crypt_advance(pointer: number): number;
  crypt_finish_formatted(pointer: number): number;
  crypt_rounds(pointer: number, count: number): void;
  crypt_finish(pointer: number): number;
  crypt_destroy(pointer: number): void;
  checksum_crc32(length: number, previous: number): number;
  checksum_crc32_be(length: number, previous: number): number;
  checksum_adler32(length: number, previous: number): number;
  checksum_create(length: number, bits: number): number;
  checksum_output_size(pointer: number): number;
  checksum_block_size(pointer: number): number;
  checksum_key(pointer: number, length: number): void;
  checksum_update(pointer: number, length: number): void;
  checksum_clone(pointer: number): number;
  checksum_finish(pointer: number): void;
  checksum_derive(pointer: number, salted: number, iterations: number, index: number): void;
  checksum_derive_rounds(pointer: number, iterations: number): void;
  checksum_destroy(pointer: number): void;
  ed25519_sign_create(): number;
  ed25519_sign_update(pointer: number, length: number): void;
  ed25519_sign_challenge(pointer: number): void;
  ed25519_sign_finish(pointer: number): void;
  ed25519_sign_destroy(pointer: number): void;
  ed25519_public_key(): void;
  ed25519_verify_create(): number;
  ed25519_verify_update(pointer: number, length: number): void;
  ed25519_verify_finish(pointer: number): number;
  ed25519_verify_destroy(pointer: number): void;
  aes_create(length: number): number;
  aes_zip_ctr(pointer: number, length: number, position: bigint): void;
  aes_ctr(pointer: number, length: number): void;
  aes_cbc(pointer: number, length: number, decrypt: boolean): void;
  aes_gcm_create(pointer: number): number;
  aes_gcm_update(pointer: number, length: number): boolean;
  aes_gcm_finish(pointer: number, verify: boolean): boolean;
  aes_gcm_destroy(pointer: number): void;
  aes_destroy(pointer: number): void;
  blowfish_create(length: number, feedbackBytes: number, decrypt: boolean): number;
  blowfish_transform(pointer: number, length: number): void;
  blowfish_destroy(pointer: number): void;
  zip_crypto_create(): number;
  zip_crypto_key(pointer: number, length: number): void;
  zip_crypto_transform(pointer: number, length: number, decode: boolean): void;
  zip_crypto_destroy(pointer: number): void;
  rc4_init(length: number): void;
  rc4_xor(length: number, x: number, y: number): number;
}
let wasm: Exports | undefined;

export function checksumRuntime(): Exports {
  return wasm ??= new globalThis.WebAssembly.Instance(loadWasm()).exports as unknown as Exports;
}
