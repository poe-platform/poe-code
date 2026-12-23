import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage, readImageMetadata } from "@poe-code/image-ast";
import { expect, it, onTestFinished } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

// Two lossless WebP frames: red at 70 ms, blue at 130 ms.
const input = Buffer.from("UklGRoQAAABXRUJQVlA4WAoAAAACAAAAAQAAAAAAQU5JTQYAAAD/////AABBTk1GKAAAAAAAAAAAAAEAAAAAAEYAAAJWUDhMDwAAAC8BAAAABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAAAEAAAAAAIIAAAJWUDhMDwAAAC8BAAAABxDR//4HIqL/AQA=", "base64");

// ImageMagick compares integer ticks before replacing the rate.
// Since 7.1.2-37, WebP input retains millisecond ticks (70 and 130 here).
// Its '<' assignment uses sigma when the old count is below rho.
const cases = [
  { first: "1001x30000", next: "1001x1000>", delays: [1001, 1001] },
  { first: "1001x30000", next: "1001x1000<", delays: [1001, 1001] },
  { first: "3x2000", next: "3x25<", delays: [120, 120] },
  { first: "7x60", next: "6>", delays: [100, 100] },
  { first: "7x60", next: "8<", delays: [0, 0] },
  { first: "7x60", next: "8x25<", delays: [1000, 1000] },
  { first: "0x30000", next: "1x25>", delays: [0, 0] },
  { first: "%[fx:1001+1000*t]x30000", next: "3000x1000>", delays: [1001, 2001] },
  { first: undefined, next: "10>", delays: [10, 10] },
  { first: undefined, next: "10x25<", delays: [2800, 5200] },
];

for (const retained of [false, true]) {
  for (const format of ["webp", "gif"]) {
    for (const reverse of [false, true]) {
      it.each(cases)(`preserves conditional delay ticks (retained=${retained}, ${format}, reverse=${reverse}): $first then $next`, async ({ first, next, delays }) => {
        const outputPath = `/out.${format}`;
        const args = ["/in.webp", ...(first === undefined ? [] : ["-set", "delay", first]),
          ...(reverse ? ["-reverse"] : []), "-set", "delay", next, "-quality", "100", outputPath];
        let output: Uint8Array;
        if (retained) {
          const filesystem = createMemoryFuseFileSystem();
          onTestFinished(() => filesystem.destroy());
          await writeFuseFile(filesystem, "/in.webp", input);
          expect(await runMagickCli(args, { filesystem, cwd: "/" })).toMatchObject({ exitCode: 0, stderr: "" });
          output = await readFuseFile(filesystem, outputPath);
        } else {
          const files = new Map([["/in.webp", new Uint8Array(input)]]);
          expect(runMagickCliSync(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
          output = files.get(outputPath)!;
        }
        // Native WebP output normalizes durations below 10 ms to 100 ms.
        const expected = delays.map(delay => format === "gif" ? Math.floor(delay / 10) * 10 : delay < 10 ? 100 : delay);
        expect(readImageMetadata(output).delay).toEqual(reverse ? expected.reverse() : expected);
        for (const page of [0, 1]) {
          expect(decodeImage(output, { page }).data).toEqual(decodeImage(input, { page: reverse ? 1 - page : page }).data);
        }
      });
    }
  }
}

it("preserves exact ticks through the asynchronous Map API", async () => {
  const files = new Map([["/in.webp", new Uint8Array(input)]]);
  expect(await runMagickCli(["/in.webp", "-set", "delay", "1001x30000", "-set", "delay", "1001x1000>", "-quality", "100", "/out.webp"], files))
    .toMatchObject({ exitCode: 0, stderr: "" });
  expect(readImageMetadata(files.get("/out.webp")!).delay).toEqual([1001, 1001]);
});
