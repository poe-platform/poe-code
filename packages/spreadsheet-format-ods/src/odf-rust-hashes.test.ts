import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it, vi } from "vitest";
import { RustHash } from "safe-bash-checksum-engine/hash";
import { createOdfXml } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { encryptOdfParts, odfEncryptionProfiles } from "./odf-encrypted-write.js";

const context = { signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 2e6, outputBytes: 2e6, cells: 5000, sheets: 10, operations: 1e9 },
  password: { async read() { return "test password"; } },
  entropy: { async read({ length }: { length: number }) { return Uint8Array.from({ length }, (_, i) => i + 1); } } };

it.each(["odf-encryption", "odf-encrypted-write"])("bundles %s without shell command dependencies", async name => {
  const result = await build({
    entryPoints: [fileURLToPath(new URL(`./${name}.ts`, import.meta.url))],
    bundle: true, write: false, platform: "browser", conditions: ["workerd"],
    loader: { ".wasm": "copy" }, outdir: "out/odf-hashes", format: "esm", metafile: true, logLevel: "silent"
  });
  expect(Object.keys(result.metafile!.inputs).filter(filename => [
    "safe-bash-contracts", "safe-bash-io-engine", "safe-bash-calendar-engine", "safe-bash-byte-input-engine"
  ].some(name => filename.includes(`/packages/${name}/`) || filename.startsWith(`packages/${name}/`)))).toEqual([]);
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports.filter(entry => !entry.path.endsWith(".wasm")))).toEqual([]);
});

// Captured before replacing the TypeScript SHA and HMAC implementations.
it.each([
  ["odf12-aes128-cbc", "0db448bfc382e78677d93346a876f80f2e0b52171830bc6e88b6f3c4cd5d690b", "da4f1f8d2897866b38bcd5ba963ac6430f8af4cc42b92c553644f4004bc00fb6"],
  ["odf12-aes192-cbc", "668950786130a70fb1be86b824ba829957b96acca5a46a2026cd1f542b28d8f7", "d7588809b9dc99ef7e3b36d52a4e3382901be283ffc3288c6686ed5712bc5a62"],
  ["odf12-aes256-cbc", "973b1093fe1a7e2501161348dee48b7742e5622a725ad6a39f9d70d564ae76e9", "0fb93398f3049912ce6678886135f7a14add0857860d21629f429416aec4c1ca"],
  ["odf12-blowfish-cfb8", "e73ae10f7745591c34ba2ca4411d4acb3f24c32e0787da6904f2d2d6a1770724", "4649377e58bf2404fe90ad30caafe6fd6b9622b658ff7c931c87bcf033ecfd6a"],
  ["odf12-blowfish-cfb64", "0874881b7bd22cd3f3bdf58db3de4802b8468db3cbb7c3982067b40e309ae8b7", "4649377e58bf2404fe90ad30caafe6fd6b9622b658ff7c931c87bcf033ecfd6a"]
])("preserves %s ciphertext and manifest through Rust hashes", async (name, ciphertext, manifest) => {
  const members = new Map([["content.xml", Uint8Array.from({ length: 40001 }, (_, i) => i % 251)]]);
  const hashes = vi.spyOn(RustHash.prototype, "update"), derive = vi.spyOn(RustHash, "pbkdf2Async");
  try {
    const result = (await encryptOdfParts(members, context, createOdfXml(context, true), odfEncryptionProfiles.get(name)!)).get("content.xml")!;
    expect(createHash("sha256").update(result.bytes).digest("hex")).toBe(ciphertext);
    expect(createHash("sha256").update(result.declaration).digest("hex")).toBe(manifest);
    expect(derive).toHaveBeenCalledOnce();
    expect(hashes.mock.contexts.length).toBeGreaterThan(0);
    for (const hash of new Set(hashes.mock.contexts)) {
      expect(hash).toBeInstanceOf(RustHash);
      if (hash instanceof RustHash) expect(() => hash.update(new Uint8Array())).toThrow("finalized or destroyed");
    }
  } finally { hashes.mockRestore(); derive.mockRestore(); }
});

it("cancels an ODF member during Rust key derivation and releases its hashes", async () => {
  const controller = new AbortController(), reason = new Error("cancel KDF"), ctx = { ...context, signal: controller.signal };
  const hashes = vi.spyOn(RustHash.prototype, "destroy"), original = RustHash.pbkdf2Async;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const derive = vi.spyOn(RustHash, "pbkdf2Async").mockImplementation((...args) => {
    timer = setTimeout(() => controller.abort(reason), 0); return original(...args);
  });
  try {
    await expect(encryptOdfParts(new Map([["content.xml", new Uint8Array(40001)]]), ctx, createOdfXml(ctx, true),
      odfEncryptionProfiles.get("odf12-aes256-cbc")!)).rejects.toBe(reason);
    expect(derive).toHaveBeenCalledOnce();
    expect(hashes).toHaveBeenCalled();
    for (const hash of new Set(hashes.mock.contexts)) {
      expect(hash).toBeInstanceOf(RustHash);
      if (hash instanceof RustHash) expect(() => hash.update(new Uint8Array())).toThrow("finalized or destroyed");
    }
  } finally { clearTimeout(timer); hashes.mockRestore(); derive.mockRestore(); }
});
