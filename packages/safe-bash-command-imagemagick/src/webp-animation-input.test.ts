import { createHash } from "node:crypto";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, readImageMetadata } from "@poe-code/image-ast";

import { runConvertCliSync, runConvertCli, runMagickCli } from "./index.js";

// ImageMagick/libwebp: two 8x8 lossless frames, red then blue, 70/190 ms, loop 3.
const input = new Uint8Array(Buffer.from("UklGRoQAAABXRUJQVlA4WAoAAAACAAAABwAABwAAQU5JTQYAAAD/////AwBBTk1GKAAAAAAAAAAAAAcAAAcAAEYAAAJWUDhMDwAAAC8HwAEABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAAAcAAAcAAL4AAABWUDhMDwAAAC8HwAEABxDR//4HIqL/AQA=", "base64"));

for (const mode of ["buffered", "retained"] as const) {
  it(`reads lossless WebP frame inventory, timing and pixels (${mode})`, async () => {
    const files = new Map([["/two.webp", input]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/two.webp", input);
    const backend = mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" };
    const info = await runConvertCli(["/two.webp", "-format", "%s:%wx%h:%T;", "info:"], backend);
    expect(info).toMatchObject({ exitCode: 0, stdout: "0:8x8:70;1:8x8:190;" });
    expect(await runConvertCli(["/two.webp", "/out.png"], backend)).toMatchObject({ exitCode: 0 });
    for (const [index, color] of [[0, [255, 0, 0, 255]], [1, [0, 0, 255, 255]]] as const) {
      const name = `/out-${index}.png`;
      const bytes = mode === "buffered" ? files.get(name)! : await readFuseFile(filesystem, name);
      expect(Array.from(decodeImage(bytes).data)).toEqual(Array.from({ length: 64 }, () => [...color]).flat());
    }
    expect(await runConvertCli(["/two.webp[1]", "/selected.png"], backend)).toMatchObject({ exitCode: 0 });
    const selected = mode === "buffered" ? files.get("/selected.png")! : await readFuseFile(filesystem, "/selected.png");
    expect(Array.from(decodeImage(selected).data.slice(0, 4))).toEqual([0, 0, 255, 255]);
    expect(await runConvertCli(["/two.webp", "/out.gif"], backend)).toMatchObject({ exitCode: 0 });
    const gif = mode === "buffered" ? files.get("/out.gif")! : await readFuseFile(filesystem, "/out.gif");
    expect(readImageMetadata(gif)).toMatchObject({ pages: 2, delay: [70, 190], loop: 3 });
  });
}

it("exposes WebP animation metadata and rejects invalid frame selection and bounds", () => {
  expect(readImageMetadata(input)).toMatchObject({ pages: 2, delay: [70, 190], loop: 3 });
  expect(Array.from(decodeImage(input, { page: 1 }).data.slice(0, 4))).toEqual([0, 0, 255, 255]);
  expect(() => decodeImage(input, { page: 2 })).toThrow("out of range");
  const outside = input.slice();
  outside[52] = 8; // First ANMF's x offset is stored in units of two pixels.
  expect(() => decodeImage(outside)).toThrow("exceeds canvas");
  const mismatch = input.slice();
  mismatch[58] = 6; // ANMF claims width 7, while the nested VP8L image is 8 wide.
  expect(() => decodeImage(mismatch)).toThrow("frame dimensions");
});

for (const scene of [undefined, 5])
for (const write of [false, true])
it(`numbers reversed WebP frames from zero: sync, scene=${scene}, write=${write}`, async () => {
  const files = new Map([["/two.webp", input]]);

  const args = ["/two.webp", "-reverse", ...(scene === undefined ? [] : ["-scene", String(scene)])];
  const run = (args: string[]) => runConvertCliSync(args, files);
  const start = scene ?? 0;
  expect(await run([...args, "-format", "%s:%T;", "info:"])).toMatchObject({ exitCode: 0, stdout: `${start}:190;${start + 1}:70;` });
  expect(await run([...args, ...(write ? ["-write", "/frame-%d.png", "null:"] : ["/frame-%d.png"])])).toMatchObject({ exitCode: 0 });
  expect([...files.keys()].map(path => path.slice(1)).sort()).toEqual([`frame-${start}.png`, `frame-${start + 1}.png`, "two.webp"]);
  for (const [index, color] of [[0, [0, 0, 255, 255]], [1, [255, 0, 0, 255]]] as const) {
    const path = `/frame-${start + index}.png`;
    const bytes = files.get(path)!;
    expect([...decodeImage(bytes).data.slice(0, 4)]).toEqual(color);
  }
});

// ImageMagick 7.1.2-37 Q16-HDRI with libwebp: full canvas followed by
// three offset patches, with 7/33/125/259 ms ANMF durations.
const patches = new Uint8Array(Buffer.from("52494646f800000057454250565038580a00000012000000070000050000414e494d06000000000000000300414e4d462e000000000000000000070000050000070000005650384c160000002f074001000750d07a14a5ff018020fc6f9b88e87f08414e4d462c000000010000000000030000030000210000005650384c130000002f03c000100f308c033546f31ff0e84144ff0300414e4d462c0000000200000100000300000300007d0000005650384c130000002f03c000100f3078233864f31ff0e84244ff0300414e4d462e000000000000010000050000030000030100005650384c150000002f05c000100f3064433b82f31ff078c74d44ff430100", "hex"));

for (const retained of [false, true])
for (const coalesce of [false, true])
it(`reports loaded WebP millisecond ticks (retained=${retained}, coalesce=${coalesce})`, async () => {
  const files = new Map([["/in.webp", patches]]);
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/in.webp", patches);
  const args = ["/in.webp", ...(coalesce ? ["-coalesce"] : []), "-format", "%w,%h|%X,%Y|%T,%D;", "-write", "info:/out.meta",
    ...(coalesce ? ["+append", "-depth", "8", "RGBA:/out.raw"] : ["null:"])];
  const result = retained
    ? await runMagickCli(args, { filesystem, cwd: "/" })
    : await runConvertCli(args, files);
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  const metadata = retained ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta")!;
  expect(new TextDecoder().decode(metadata)).toBe(coalesce
    ? "8,6|+0,+0|7,None;8,6|+0,+0|33,None;8,6|+0,+0|125,None;8,6|+0,+0|259,None;"
    : "8,6|+0,+0|7,None;4,4|+2,+0|33,None;4,4|+4,+2|125,None;6,4|+0,+2|259,None;");
  if (coalesce) {
    const pixels = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
    expect(pixels.byteLength).toBe(8 * 6 * 4 * 4);
    expect(createHash("sha256").update(pixels).digest("hex")).toBe("c43fc113d1bae2447c8f3a3ec464128d0f632e9e46043978012af436cb9e0269");
  }
});
