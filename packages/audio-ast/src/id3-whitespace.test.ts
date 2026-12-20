import { expect, it } from "vitest";
import { parseId3, parseId3v1 } from "./id3.js";
import { probeId3Source } from "./id3-source.js";

for (const encoding of [0, 1, 2, 3]) {
  it(`preserves ID3v2 whitespace and stops at text terminators in encoding ${encoding}`, async () => {
    for (const title of [" Tune  ", "\tTune\t\t", "   ", "\nTune\n", "Plain", "Écho"]) {
      for (const suffix of ["", "\0discarded  "]) {
        const value = title + suffix;
        const text = encoding === 0 ? Array.from(value, char => char.charCodeAt(0))
          : encoding === 1 ? [255, 254, ...Array.from(value).flatMap(char => [char.charCodeAt(0), 0])]
            : encoding === 2 ? Array.from(value).flatMap(char => [0, char.charCodeAt(0)])
              : [...new TextEncoder().encode(value)];
        const data = [encoding, ...text];
        const bytes = Uint8Array.from([73, 68, 51, 4, 0, 0, 0, 0, 0, 10 + data.length,
          84, 73, 84, 50, 0, 0, 0, data.length, 0, 0, ...data]);
        expect(parseId3(bytes).tags).toEqual({ title });
        expect((await probeId3Source({ size: bytes.length,
          async read(offset, length) { return bytes.slice(offset, offset + length); }
        })).tags).toEqual({ title });
      }
    }
  });
}

it("still trims ID3v1 fixed-width padding", () => {
  const bytes = new Uint8Array(128).fill(32);
  bytes.set(new TextEncoder().encode("TAG Tune"));
  bytes[127] = 0;
  expect(parseId3v1(bytes).title).toBe(" Tune");
});
