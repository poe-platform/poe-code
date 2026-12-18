import {execFileSync} from "node:child_process";
import {mkdir, readFile, writeFile} from "node:fs/promises";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {resolveCargoTargetDirectory} from "../../mcp-protocol-rust/scripts/cargo-target.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const target = resolveCargoTargetDirectory(resolve(root, "../.."));
execFileSync("cargo", ["rustc", "--manifest-path", resolve(root, "Cargo.toml"), "--locked", "--lib", "--crate-type", "cdylib", "--features", "wasm", "--release", "--target", "wasm32-wasip1", "--target-dir", target], {stdio: "inherit"});
const wasm = await readFile(resolve(target, "wasm32-wasip1/release/safe_bash_compression_engine.wasm"));
await mkdir(resolve(root, "dist"), {recursive: true});
await writeFile(resolve(root, "dist/codec.wasm"), wasm);
await writeFile(resolve(root, "dist/wasm.js"), `export const wasmBase64 = ${JSON.stringify(wasm.toString("base64"))};\n`);
await writeFile(resolve(root, "dist/wasm.d.ts"), "export declare const wasmBase64: string;\n");

// Read the linked memory minimum; do not duplicate Rust's stack/data layout.
let offset = 8;
const unsigned = () => {
  let value = 0, shift = 0, byte;
  do { byte = wasm[offset++]; value += (byte & 127) * 2 ** shift; shift += 7; } while (byte & 128);
  return value;
};
let initialMemoryBytes;
while (offset < wasm.length) {
  const section = wasm[offset++];
  const length = unsigned();
  const end = offset + length;
  if (section === 5) {
    if (unsigned() !== 1 || unsigned() !== 0) throw new Error("unexpected codec memory declaration");
    initialMemoryBytes = unsigned() * 65536;
    break;
  }
  offset = end;
}
if (!initialMemoryBytes) throw new Error("missing codec memory declaration");
await writeFile(resolve(root, "dist/wasm-memory.js"), `export const initialMemoryBytes = ${initialMemoryBytes};\n`);
await writeFile(resolve(root, "dist/wasm-memory.d.ts"), "export declare const initialMemoryBytes: number;\n");
