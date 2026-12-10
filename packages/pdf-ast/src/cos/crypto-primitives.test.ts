import { createCipheriv, createDecipheriv, createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { RustHash } from "safe-bash-checksum-engine";
import { RustAes } from "safe-bash-checksum-engine/aes";
import * as rc4 from "safe-bash-checksum-engine/rc4";
import { rc4Transform } from "./security.js";
import { CipherTransformFactory, Dict, Name, PDF17, PDF20 } from "../vendor/pdfjs-fonts.mjs";
import {
  aesCbcDecrypt,
  aesCbcEncrypt,
  md5Bytes,
} from "./crypto-primitives.js";

vi.mock("safe-bash-checksum-engine/rc4", { spy: true });

describe("crypto-primitives parity with node:crypto", () => {
  it("shares Rust RC4 while retaining owned output and resumable cipher state", () => {
    const xor = vi.spyOn(rc4, "xorRc4"), state: Partial<rc4.Rc4State> = {};
    const key = Buffer.from("Key"), input = Buffer.from("Plaintext"), output: Uint8Array[] = [];
    try {
      output.push(rc4Transform(key, input.subarray(0, 1), state));
      const permutation = state.s;
      key.fill(0);
      output.push(rc4Transform(key, input.subarray(1, 4), state));
      output.push(rc4Transform(key, input.subarray(4), state));
      expect(input.toString()).toBe("Plaintext");
      input.fill(0);
      expect(Buffer.concat(output).toString("hex")).toBe("bbf316e8d940af0ad3");
      expect(state.s).toBe(permutation);
      expect(xor).toHaveBeenCalledTimes(3);
    } finally { xor.mockRestore(); }
  });

  it("retains zero-extended MD5 rounds for admitted long legacy PDF key declarations", () => {
    // Independent Node MD5/RC4 vector for the reader's accepted revision-3 /Length 192 profile.
    const dict = new Dict();
    for (const [name, value] of Object.entries({Filter: Name.get("Standard"), V: 2, R: 3, Length: 192, P: -4,
      O: Buffer.alloc(32, 7).toString("latin1"),
      U: Buffer.from("8057ef5b3a8e352fe5bf64be83052fa4" + "00".repeat(16), "hex").toString("latin1")})) dict.set(name, value);
    const factory = new CipherTransformFactory(dict, Buffer.alloc(16, 11).toString("latin1"), "reader");
    expect(factory.encryptionKey).toEqual(new Uint8Array(Buffer.from("979dedb0ff2e7009947c9fe40422c285", "hex")));
  });

  it("uses shared Rust digests for PDF revision 5 and 6 password hashing", () => {
    const update = vi.spyOn(RustHash.prototype, "update");
    try {
      const password = new TextEncoder().encode("password"), salt = Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8);
      // Captured from the vendored PDF.js implementation before replacing its digests.
      const expected = ["22d08d1860cb92edcadda1451a4aebb49c1873722bbfca2aef1a7e5f51e69935",
        "a6353138e2e62bf540145022a4c210ddd44c8cba248bb6063bc7a4c923540e67"];
      for (const owner of [false, true]) {
        const user = owner ? Uint8Array.from({length: 48}, (_, i) => i) : new Uint8Array();
        const input = new Uint8Array([...password, ...salt, ...user]);
        expect(new PDF17()._hash(password, input, user)).toEqual(new Uint8Array(createHash("sha256").update(input).digest()));
        expect(Buffer.from(new PDF20()._hash(password, input, user)).toString("hex")).toBe(expected[Number(owner)]);
      }
      expect(update.mock.calls.length).toBeGreaterThan(100);
    } finally { update.mockRestore(); }
  });

  it("uses shared Rust AES for PDF revision 6 password hashing and releases native keys", () => {
    const encrypt = vi.spyOn(RustAes.prototype, "encryptCbc"), destroy = vi.spyOn(RustAes.prototype, "destroy");
    try {
      const password = new TextEncoder().encode("password");
      const input = new Uint8Array([...password, 1, 2, 3, 4, 5, 6, 7, 8]);
      expect(Buffer.from(new PDF20()._hash(password, input, new Uint8Array())).toString("hex"))
        .toBe("22d08d1860cb92edcadda1451a4aebb49c1873722bbfca2aef1a7e5f51e69935");
      expect(encrypt.mock.calls.length).toBeGreaterThanOrEqual(64);
      expect(destroy.mock.calls.length).toBe(encrypt.mock.calls.length);
      for (const instance of destroy.mock.contexts) {
        if (!(instance instanceof RustAes)) throw new Error("Expected a Rust AES instance");
        expect(() => instance.encryptCbc(new Uint8Array(), new Uint8Array(16))).toThrow(/destroyed/);
      }
    } finally { encrypt.mockRestore(); destroy.mockRestore(); }
  });

  it("hashes separate PDF chunks without a whole-input allocation", () => {
    const input = new Uint8Array(140_000).map((_, i) => i & 0xff);
    const expected = new Uint8Array(createHash("md5").update(input).digest());
    const allocations: number[] = [];
    vi.stubGlobal("Uint8Array", new Proxy(Uint8Array, {
      construct(target, args) {
        const value = Reflect.construct(target, args) as Uint8Array;
        allocations.push(value.length);
        return value;
      },
    }));
    try {
      expect(md5Bytes([input.subarray(0, 70_000), input.subarray(70_000)])).toEqual(expected);
      expect(Math.max(...allocations)).toBeLessThanOrEqual(65_536);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("matches MD5 across empty, short, and multi-block payloads", () => {
    const payloads = [
      new Uint8Array(0),
      new TextEncoder().encode("abc"),
      new TextEncoder().encode("The quick brown fox jumps over the lazy dog"),
      new Uint8Array(256).map((_, i) => (i * 37) & 0xff),
    ];

    for (const p of payloads) {
      expect(md5Bytes([p])).toEqual(new Uint8Array(createHash("md5").update(p).digest()));
    }
  });

  it("matches AES-128-CBC and AES-256-CBC with and without PKCS#7 padding", () => {
    const key128 = new Uint8Array(16).map((_, i) => i + 1);
    const key256 = new Uint8Array(32).map((_, i) => (i * 3 + 7) & 0xff);
    const iv = new Uint8Array(16).map((_, i) => (i * 11) & 0xff);
    const msg = new TextEncoder().encode("Hello PDF 2.0 AES-256-CBC Encryption Engine!");

    const c256 = createCipheriv("aes-256-cbc", key256, iv);
    const expected256 = new Uint8Array(Buffer.concat([c256.update(msg), c256.final()]));
    const actual256 = aesCbcEncrypt(key256, iv, msg, true);
    expect(actual256).toEqual(expected256);
    expect(aesCbcDecrypt(key256, iv, actual256, true)).toEqual(msg);

    const block32 = new Uint8Array(32).map((_, i) => (i * 13) & 0xff);
    const c128NoPad = createCipheriv("aes-128-cbc", key128, iv);
    c128NoPad.setAutoPadding(false);
    const expected128NoPad = new Uint8Array(Buffer.concat([c128NoPad.update(block32), c128NoPad.final()]));
    const actual128NoPad = aesCbcEncrypt(key128, iv, block32, false);
    expect(actual128NoPad).toEqual(expected128NoPad);
    const d128NoPad = createDecipheriv("aes-128-cbc", key128, iv);
    d128NoPad.setAutoPadding(false);
    expect(aesCbcDecrypt(key128, iv, actual128NoPad, false)).toEqual(
      new Uint8Array(Buffer.concat([d128NoPad.update(expected128NoPad), d128NoPad.final()]))
    );
  });

  it("rejects out-of-range PKCS#7 padding, mixed padding bytes, and truncated ciphertext like node:crypto", () => {
    const key256 = new Uint8Array(32).map((_, i) => (i * 5 + 3) & 0xff);
    const iv = new Uint8Array(16).map((_, i) => (i * 7 + 1) & 0xff);
    const emptyEncrypted = aesCbcEncrypt(key256, iv, new Uint8Array(0), true);

    // 1. Out-of-range final padding byte (0): flip IV byte 15 by XOR 16
    const badIvZero = iv.slice();
    badIvZero[15]! ^= 16;
    expect(() => {
      const d = createDecipheriv("aes-256-cbc", key256, badIvZero);
      d.update(emptyEncrypted);
      d.final();
    }).toThrow();
    expect(() => aesCbcDecrypt(key256, badIvZero, emptyEncrypted, true)).toThrow(/padding/i);

    // 2. Mixed/disagreeing padding bytes: flip IV byte 14 by XOR 1 so final byte is still 16 but byte 14 is 17
    const badIvMixed = iv.slice();
    badIvMixed[14]! ^= 1;
    expect(() => {
      const d = createDecipheriv("aes-256-cbc", key256, badIvMixed);
      d.update(emptyEncrypted);
      d.final();
    }).toThrow();
    expect(() => aesCbcDecrypt(key256, badIvMixed, emptyEncrypted, true)).toThrow(/padding/i);

    // 3. Truncated ciphertext and empty ciphertext with autoPad=true
    expect(() => aesCbcDecrypt(key256, iv, emptyEncrypted.subarray(0, 15), true)).toThrow(/length/i);
    expect(() => aesCbcDecrypt(key256, iv, new Uint8Array(0), true)).toThrow(/length/i);
  });
});
