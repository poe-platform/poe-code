import { expect, it } from "vitest";
import { runConvertCli } from "./index.js";

// ImageMagick 7.1.2-35 and -37 clear overlapping RGB when either alpha is zero.
for (const depth of [8, 16]) {
  const max = depth === 8 ? 255 : 65535;
  const rgb = depth === 8 ? [91, 119, 207] : [23390, 30589, 53208];
  const half = depth === 8 ? 128 : 32897;
  const destination = [0, 0, half, max, half, 1].flatMap(alpha => [...rgb, alpha]);
  const source = [0, max, 0, max, half, 1].flatMap(alpha => [max, 0, max, alpha]);

  for (const alphaOff of [false, true]) {
    it(`DstIn clears transparent overlap at depth ${depth}, alpha off=${alphaOff}`, async () => {
      const files = new Map<string, Uint8Array>();
      for (const [name, samples] of [["base", destination], ["top", source]] as const) {
        const bytes = Buffer.alloc(samples.length * depth / 8);
        samples.forEach((sample, index) => {
          if (depth === 16) bytes.writeUInt16BE(sample, index * 2);
          else bytes[index] = sample;
        });
        files.set(`/${name}.rgba`, bytes);
      }
      const result = await runConvertCli([
        "-size", "6x1", "-depth", String(depth), "-endian", "MSB", "/base.rgba", "/top.rgba",
        "-compose", "DstIn", "-composite", ...(alphaOff ? ["-alpha", "off"] : []), "rgba:/out.raw",
      ], files);
      expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
      const bytes = Buffer.from(files.get("/out.raw")!);
      const actual = depth === 8 ? [...bytes]
        : Array.from({ length: bytes.length / 2 }, (_, index) => bytes.readUInt16BE(index * 2));
      expect(actual).toEqual([
        ...[0, 0, 0].flatMap(() => [0, 0, 0, alphaOff ? max : 0]),
        ...rgb, max,
        ...rgb, alphaOff ? max : Math.round(half * half / max),
        // A positive product rounded to zero alpha must still retain its RGB.
        ...rgb, alphaOff ? max : 0,
      ]);
    });
  }
}

it("DestIn clears transparent source RGB through its legacy alias", async () => {
  const files = new Map<string, Uint8Array>([
    ["/base.rgba", Uint8Array.of(91, 119, 207, 128)],
    ["/top.rgba", Uint8Array.of(162, 172, 170, 0)],
  ]);
  const result = await runConvertCli([
    "-size", "1x1", "-depth", "8", "/base.rgba", "/top.rgba", "-compose", "DestIn", "-composite", "rgba:/out.raw",
  ], files);
  expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
  expect([...files.get("/out.raw")!]).toEqual([0, 0, 0, 0]);
});
