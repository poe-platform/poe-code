import {loadWasm} from "#ssh-wasm";

interface KeyResult {
  publicKey: string;
  signature: string;
  namespace: string;
  privateKey: string;
  fingerprint: string;
  comment: string;
  bits: number;
  algorithm: string;
}
interface KeyRuntime {
  memory: WebAssembly.Memory;
  keys_create(length: number): number;
  keys_data(buffer: number): number;
  keys_length(buffer: number): number;
  keys_run(buffer: number): number;
  keys_destroy(buffer: number): void;
}
let runtime: KeyRuntime | undefined;
export function sshKey(request: {
  action: "generate" | "public" | "fingerprint" | "rewrite" | "sign" | "signature" | "verify" | "certificate";
  key?: string;
  keyType?: string;
  bits?: number;
  password?: string;
  newPassword?: string;
  comment?: string;
  rounds?: number;
  payload?: number[];
  namespace?: string;
  hash?: "sha256" | "sha512";
}): KeyResult {
  const wasm = runtime ??= new WebAssembly.Instance(loadWasm()).exports as unknown as KeyRuntime;
  const input = new TextEncoder().encode(JSON.stringify(request));
  const buffer = wasm.keys_create(input.length + 32);
  const seed = new Uint8Array(32);
  try {
    const bytes = new Uint8Array(wasm.memory.buffer, wasm.keys_data(buffer), input.length + 32);
    if (request.action === "generate" || request.action === "rewrite" || request.action === "sign") globalThis.crypto.getRandomValues(seed);
    bytes.set(seed);
    bytes.set(input, 32);
    const success = wasm.keys_run(buffer);
    const text = new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, wasm.keys_data(buffer), wasm.keys_length(buffer)));
    if (!success) throw new Error(text);
    return JSON.parse(text) as KeyResult;
  } finally { seed.fill(0); input.fill(0); wasm.keys_destroy(buffer); }
}
