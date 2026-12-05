import { createHash, pbkdf2Sync } from "node:crypto";
import { expect, it, vi } from "vitest";
import { RustHash } from "safe-bash-checksum-engine";
import { createOdfXml } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { deriveOdfKey } from "./odf-encryption.js";
import { encryptOdfParts, odfEncryptionProfiles } from "./odf-encrypted-write.js";

const context = { signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 2e6, outputBytes: 2e6, cells: 5000, sheets: 10, operations: 1e9 },
  password: { async read() { return "test password"; } },
  entropy: { async read({ length }: { length: number }) { return Uint8Array.from({ length }, (_, i) => i + 1); } } };

// Captured before replacing the TypeScript SHA and HMAC implementations.
it.each([
  ["odf12-aes128-cbc", "0db448bfc382e78677d93346a876f80f2e0b52171830bc6e88b6f3c4cd5d690b", "da4f1f8d2897866b38bcd5ba963ac6430f8af4cc42b92c553644f4004bc00fb6"],
  ["odf12-aes192-cbc", "668950786130a70fb1be86b824ba829957b96acca5a46a2026cd1f542b28d8f7", "d7588809b9dc99ef7e3b36d52a4e3382901be283ffc3288c6686ed5712bc5a62"],
  ["odf12-aes256-cbc", "973b1093fe1a7e2501161348dee48b7742e5622a725ad6a39f9d70d564ae76e9", "0fb93398f3049912ce6678886135f7a14add0857860d21629f429416aec4c1ca"],
  ["odf12-blowfish-cfb8", "e73ae10f7745591c34ba2ca4411d4acb3f24c32e0787da6904f2d2d6a1770724", "4649377e58bf2404fe90ad30caafe6fd6b9622b658ff7c931c87bcf033ecfd6a"],
  ["odf12-blowfish-cfb64", "0874881b7bd22cd3f3bdf58db3de4802b8468db3cbb7c3982067b40e309ae8b7", "4649377e58bf2404fe90ad30caafe6fd6b9622b658ff7c931c87bcf033ecfd6a"]
])("preserves %s ciphertext and manifest through Rust hashes", async (name, ciphertext, manifest) => {
  const members = new Map([["content.xml", Uint8Array.from({ length: 40001 }, (_, i) => i % 251)]]);
  const hashes = vi.spyOn(RustHash.prototype, "update");
  try {
    const result = (await encryptOdfParts(members, context, createOdfXml(context, true), odfEncryptionProfiles.get(name)!)).get("content.xml")!;
    expect(createHash("sha256").update(result.bytes).digest("hex")).toBe(ciphertext);
    expect(createHash("sha256").update(result.declaration).digest("hex")).toBe(manifest);
    expect(hashes.mock.contexts.length).toBeGreaterThan(0);
    for (const hash of new Set(hashes.mock.contexts)) {
      expect(hash).toBeInstanceOf(RustHash);
      if (hash instanceof RustHash) expect(() => hash.update(new Uint8Array())).toThrow("finalized or destroyed");
    }
  } finally { hashes.mockRestore(); }
});

it.each([[0, 0, 1, 16], [65, 63, 2, 24], [129, 65, 257, 32], [3, 131073, 2, 56]])(
  "derives ODF keys with Rust HMAC across boundaries (%s/%s/%s/%s)", async (keyLength, saltLength, iterations, length) => {
    const key = Uint8Array.from({ length: keyLength + 6 }, (_, i) => i * 17 + 3).subarray(3, 3 + keyLength);
    const salt = Uint8Array.from({ length: saltLength + 6 }, (_, i) => i * 197 + 11).subarray(3, 3 + saltLength);
    const savedKey = key.slice(), savedSalt = salt.slice(), clones = vi.spyOn(RustHash.prototype, "clone");
    try {
      expect(Buffer.from(await deriveOdfKey(key, salt, iterations, length, context))).toEqual(pbkdf2Sync(key, salt, iterations, length, "sha1"));
      expect(key).toEqual(savedKey); expect(salt).toEqual(savedSalt);
      expect(clones).toHaveBeenCalled();
      for (const hash of new Set(clones.mock.contexts)) {
        expect(hash).toBeInstanceOf(RustHash);
        if (hash instanceof RustHash) expect(() => hash.update(new Uint8Array())).toThrow("finalized or destroyed");
      }
      for (const result of clones.mock.results) expect(() => result.value.update(new Uint8Array())).toThrow("finalized or destroyed");
    } finally { clones.mockRestore(); }
  });

it.each([false, true])("cleans up Rust ODF HMAC on cancellation (before=%s)", async before => {
  const controller = new AbortController(), reason = new Error("cancel KDF"), hashes = vi.spyOn(RustHash.prototype, "destroy");
  const key = new Uint8Array(20).fill(7), salt = new Uint8Array(16).fill(11);
  if (before) controller.abort(reason);
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await expect(deriveOdfKey(key, salt, 1024, 32, { ...context, signal: controller.signal })).rejects.toBe(reason);
    expect(hashes).toHaveBeenCalled();
    for (const hash of new Set(hashes.mock.contexts)) {
      expect(hash).toBeInstanceOf(RustHash);
      if (hash instanceof RustHash) expect(() => hash.update(new Uint8Array())).toThrow("finalized or destroyed");
    }
    expect(key).toEqual(new Uint8Array(20).fill(7)); expect(salt).toEqual(new Uint8Array(16).fill(11));
  } finally { clearTimeout(timer); hashes.mockRestore(); }
});
