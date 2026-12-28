import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";

const faces = {
  "LiberationSans-Regular": "4659bc0c58c5028dd488ec928d41d9265db43d9b669fc14ca8b0832daca7b144",
  "DejaVuSans-2.35": "3fdf69cabf06049ea70a00b5919340e2ce1e6d02b0cc3c4b44fb6801bd1e0d22",
  "DejaVuSans": "ae7b7855e115a5966d8b1b3f80f254ccc117ec86f9965e202ee2940453837280",
  "DejaVuSans-Bold": "5c1247acef7f2b8522a31742c76d6adcb5569bacc0be7ceaa4dc39dd252ce895",
  "DejaVuSansMono-Bold": "3a3c502eeff669a231549e80df9f7c49de109bafe303170409e905d0b31a38fe",
  "DejaVuSansMono-Oblique": "3d7955616e69721f7edb8e1b7a580f8fbd7d737111c6b54266ddc1d9ef13202f",
  "DejaVuSansMono-BoldOblique": "a5251173370e30760e6919711dcd33e149d216ca4814eb74332bda03fcc7e834"
};

it.each(Object.entries(faces))("decodes exact, independently owned %s font bytes", async (name, hash) => {
  const { decodeFont } = await import("../dist/decode.js");
  const { default: font } = await import("../dist/latin/" + name + ".js");
  const original = readFileSync(new URL("../assets/" + name + ".ttf", import.meta.url));
  expect(createHash("sha256").update(original).digest("hex")).toBe(hash);
  expect(font.size).toBe(original.length);
  const bytes = decodeFont(font);
  expect(Buffer.from(bytes).equals(original)).toBe(true);
  bytes.fill(0);
  expect(Buffer.from(decodeFont(font)).equals(original)).toBe(true);
});

it("rejects a wrong decoded length before expanding bundled font data", async () => {
  const { decodeFont } = await import("../dist/decode.js");
  const { default: font } = await import("../dist/latin/LiberationSans-Regular.js");
  expect(() => decodeFont({ ...font, size: font.size + 1 })).toThrow("Invalid bundled font length");
});

it("keeps the seven shared font archives below 1.85 MB", async () => {
  let bytes = 0;
  for (const name of Object.keys(faces)) {
    const { default: font } = await import("../dist/latin/" + name + ".js");
    bytes += atob(font.zip).length;
  }
  expect(bytes).toBeLessThan(1_850_000);
});
