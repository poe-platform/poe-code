import { createDecipheriv, createHash, pbkdf2Sync } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { expect, it, vi } from "vitest";
import { RustAes } from "safe-bash-checksum-engine/aes";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createOdfXml } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { decryptOdfEntries } from "./odf-encryption.js";
import { encryptOdfParts } from "./odf-encrypted-write.js";

const context = { signal: new AbortController().signal, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 2e6, outputBytes: 2e6, cells: 5000, sheets: 10, operations: 1e9 },
  password: { async read() { return "test password"; } },
  entropy: { async read({ length }: { length: number }) { return Uint8Array.from({ length }, (_, i) => i + 1); } } };
let seed = 7;
const plaintext = Uint8Array.from({ length: 40001 }, () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed >>> 24; });

function encryptedMember(part: { bytes: Uint8Array; size: number; declaration: string }) {
  return {
    manifest: parseXml(`<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="content.xml" manifest:size="${part.size}">${part.declaration}</manifest:file-entry></manifest:manifest>`),
    entries: new Map([["content.xml", { method: 0, size: part.bytes.length }]]),
    read: async () => part.bytes
  };
}

it.each([16, 24, 32])("shares one Rust AES-%s CBC key across ODF chunks", async keyBytes => {
  const encrypt = vi.spyOn(RustAes.prototype, "encryptCbc"), decrypt = vi.spyOn(RustAes.prototype, "decryptCbc");
  const saved = plaintext.slice(), cleanups: (() => void)[] = [];
  const ctx = { ...context, own(cleanup: () => void) { cleanups.push(cleanup); } };
  try {
    const part = (await encryptOdfParts(new Map([["content.xml", plaintext]]), ctx, createOdfXml(ctx, true), { cipher: "aes-cbc", keyBytes })).get("content.xml")!;
    expect(part.bytes.length).toBeGreaterThan(32768);
    const salt = Uint8Array.from({ length: 16 }, (_, i) => i + 1), iv = salt.map(byte => byte + 16);
    const key = pbkdf2Sync(createHash("sha256").update("test password").digest(), salt, 1024, keyBytes, "sha1");
    const cipher = createDecipheriv(`aes-${keyBytes * 8}-cbc`, key, iv).setAutoPadding(false);
    const padded = Buffer.concat([cipher.update(part.bytes), cipher.final()]);
    expect(new Uint8Array(inflateRawSync(padded.subarray(0, padded.length - padded.at(-1)!)))).toEqual(plaintext);
    const member = encryptedMember(part);
    const result = await decryptOdfEntries(member.manifest, member.entries, member.read, ctx, () => {}, 2e6, 2e6);
    expect(result.get("content.xml")).toEqual(plaintext);
    expect(plaintext).toEqual(saved);
    for (const spy of [encrypt, decrypt]) {
      expect(spy).toHaveBeenCalledTimes(3);
      expect(new Set(spy.mock.contexts).size).toBe(1);
      for (const args of spy.mock.calls) { expect(args[0].length).toBeLessThanOrEqual(16384); expect(args[2]).toBe(false); }
      const aes = spy.mock.contexts[0]; expect(aes).toBeInstanceOf(RustAes);
      if (aes instanceof RustAes) expect(() => aes.encryptCbc(new Uint8Array(), iv)).toThrow("destroyed");
    }
  } finally { encrypt.mockRestore(); decrypt.mockRestore(); for (const cleanup of cleanups) cleanup(); }
});

it.each(["encryptCbc", "decryptCbc"] as const)("cleans up an ODF Rust key after %s cancellation", async method => {
  const controller = new AbortController(), reason = new Error("cancel AES"), ctx = { ...context, signal: controller.signal };
  const profile = { cipher: "aes-cbc" as const, keyBytes: 32 };
  const part = (await encryptOdfParts(new Map([["content.xml", plaintext]]), context, createOdfXml(context, true), profile)).get("content.xml")!;
  const member = encryptedMember(part), saved = part.bytes.slice(), original = RustAes.prototype[method];
  const spy = vi.spyOn(RustAes.prototype, method).mockImplementation(function(this: RustAes, ...args) {
    const output = original.apply(this, args); controller.abort(reason); return output;
  });
  try {
    const pending = method === "encryptCbc"
      ? encryptOdfParts(new Map([["content.xml", plaintext]]), ctx, createOdfXml(ctx, true), profile)
      : decryptOdfEntries(member.manifest, member.entries, member.read, ctx, () => {}, 2e6, 2e6);
    await expect(pending).rejects.toBe(reason);
    expect(spy).toHaveBeenCalledTimes(1);
    const aes = spy.mock.contexts[0]; expect(aes).toBeInstanceOf(RustAes);
    if (aes instanceof RustAes) expect(() => aes.encryptCbc(new Uint8Array(), new Uint8Array(16))).toThrow("destroyed");
    expect(part.bytes).toEqual(saved);
  } finally { spy.mockRestore(); }
});

it("cleans up an ODF Rust key when the password is incorrect", async () => {
  const part = (await encryptOdfParts(new Map([["content.xml", plaintext]]), context, createOdfXml(context, true), { cipher: "aes-cbc", keyBytes: 16 })).get("content.xml")!;
  const member = encryptedMember(part), decrypt = vi.spyOn(RustAes.prototype, "decryptCbc");
  try {
    await expect(decryptOdfEntries(member.manifest, member.entries, member.read,
      { ...context, password: { async read() { return "incorrect"; } } }, () => {}, 2e6, 2e6)).rejects.toThrow("encrypted content could not be verified");
    expect(decrypt).toHaveBeenCalled();
    const aes = decrypt.mock.contexts[0]; expect(aes).toBeInstanceOf(RustAes);
    if (aes instanceof RustAes) expect(() => aes.encryptCbc(new Uint8Array(), new Uint8Array(16))).toThrow("destroyed");
  } finally { decrypt.mockRestore(); }
});
