import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { encodeQr, QrEncodingError, type EncodeOptions } from "./encoder.js";

for (const [length, version] of [[4096, 30], [7089, 40]] as const) {
  test(`automatic segmentation scans ${length} digits in linear work`, () => {
    let reads = 0;
    const bytes = new TextEncoder().encode("0123456789".repeat(Math.ceil(length / 10)).slice(0, length));
    const data = new Proxy(bytes, {
      get(target, key) {
        if (typeof key === "string" && /^\d+$/.test(key)) {
          assert.ok(++reads <= length * 32, "segmentation repeatedly scans input ranges");
        }
        return Reflect.get(target, key, target);
      }
    });
    assert.equal(encodeQr(data).version, version);
  });
}

const text = new TextEncoder();
// Recorded matrices retain optimal segmentation and tie ordering at mode boundaries.
const mixed: [string, Uint8Array, EncodeOptions, number, string][] = [
  ["numeric groups", text.encode("a123456789012345678901234567890ABCDEF12345678z"), {}, 2,
    "d2c2b27920dc6a1e620dca84ebd855fbc52c75acde28023c19bd02ce71bad1a4"],
  ["alphanumeric groups", text.encode("aABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890123456789z"), {}, 3,
    "dde0bbc4320308e02ddaac81cb92ca76e1fb6017c6ac4857d1cc464a9a7b4003"],
  ["byte count width", text.encode("a".repeat(256) + "12345678901234567890"), { version: 9 }, 10,
    "5444f289e965eef77c0aa03f457b3763a116ad245e9ea7c22c00e85aac5bba13"],
  ["numeric count width", text.encode("1".repeat(1024) + "a"), { version: 9 }, 14,
    "16b548cf6aef78cc16bd60aa148a06bb0988d6cac99d6d48c09684f6ac589720"],
  ["Kanji at odd and even offsets", Uint8Array.from([
    97, ...Array<number>(24).fill(0x81), 97, 0x81, ...Array<number>(24).fill(0x81), 0
  ]), { kanji: true }, 3,
    "9daf381fe63b8968937c72084f191b5ec3d36078beb7d384ac2980c6120beddd"],
  ["Micro mixed modes", text.encode("123456789012345a"), { micro: true }, 3,
    "5c7833f5bc5e9f802849144531e34cb1dc354eff7b6d6deb136945203b52ce13"],
  ["structured append mixed modes", text.encode("123456789012345a"), { append: [0, 2, 7] }, 1,
    "211ac8875bea4698a28252eeb4764bb3bf2eac1509c2a9f731a4004bbdb1d205"]
];

for (const [name, data, options, version, hash] of mixed) {
  test(`segmentation preserves ${name}`, () => {
    const qr = encodeQr(data, options);
    assert.equal(qr.version, version);
    assert.equal(createHash("sha256")
      .update(qr.modules.map(row => row.map(value => value ? "1" : "0").join("")).join("\n"))
      .digest("hex"), hash);
  });
}

// Version 40 capacities from the QR mode/ECC capacity table, in characters.
for (const [level, numeric, alpha, byte, kanji] of [
  ["L", 7089, 4296, 2953, 1817],
  ["M", 5596, 3391, 2331, 1435],
  ["Q", 3993, 2420, 1663, 1024],
  ["H", 3057, 1852, 1273, 784]
] as const) {
  for (const [mode, count, unit] of [
    ["numeric", numeric, [49]],
    ["alphanumeric", alpha, [65]],
    ["byte", byte, [0]],
    ["Kanji", kanji, [0x93, 0xfa]]
  ] as const) {
    test(`automatic ${mode} retains level ${level} maximum capacity`, () => {
      const data = Uint8Array.from({ length: (count + 1) * unit.length }, (_, i) => unit[i % unit.length]!);
      const options = { level, kanji: mode === "Kanji" };
      assert.equal(encodeQr(data.subarray(0, count * unit.length), options).version, 40);
      assert.throws(() => encodeQr(data, options), QrEncodingError);
    });
  }
}
