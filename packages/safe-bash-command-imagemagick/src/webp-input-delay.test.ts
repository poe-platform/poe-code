import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { decodeImage, readImageMetadata } from "@poe-code/image-ast";

import { runConvertCliSync, runMagickCli } from "./index.js";

// libwebp lossless 8x6 animation: red then blue, with 75/195 ms durations
// and loop 3. ImageMagick 7.1.2-37 reports 75/195 ticks.
const encoded = "UklGRowAAABXRUJQVlA4WAoAAAACAAAABwAABQAAQU5JTQYAAAD/////AwBBTk1GLAAAAAAAAAAAAAcAAAUAAEsAAAJWUDhMFAAAAC8HQAEABxD9j/4HAILwv20iov8hQU5NRiwAAAAAAAAAAAAHAAAFAADDAAAAVlA4TBQAAAAvB0ABAAcQ0f/+BwCC8L9tIqL/IQ==";

for (const retained of [false, true])
  it.each([
    { before: [], after: [], delays: [75, 195], ticks: "75;195;" },
    { before: ["-delay", "19"], after: [], delays: [190, 190], ticks: "19;19;" },
    { before: ["-delay", "19x1000"], after: [], delays: [19, 19], ticks: "19;19;" },
    { before: [], after: ["-set", "delay", "75x1000"], delays: [75, 75], ticks: "75;75;" },
  ])(`rewrites WebP with native input timing and explicit overrides (retained=${retained}): $before $after`, async ({ before, after, delays, ticks }) => {
    const input = Buffer.from(encoded, "base64");
    expect(decodeImage(input, { animated: true }).delay).toEqual([75, 195]);
    const files = new Map<string, Uint8Array>([["/in.webp", input]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.webp", input);

    const argv = [...before, "/in.webp", ...after, "-define", "webp:lossless=true", "-write", "/out.webp", "-format", "%T;", "info:"];

    const result = retained ? await runMagickCli(argv, { filesystem, cwd: "/" }) : runConvertCliSync(argv, files);
    expect(result).toMatchObject({ exitCode: 0 });
    expect(result.stdout).toBe(ticks);
    const output = retained ? await readFuseFile(filesystem, "/out.webp") : files.get("/out.webp")!;
    expect(readImageMetadata(output)).toMatchObject({ delay: delays, loop: 3, pages: 2 });
    for (const page of [0, 1]) {
      const original = decodeImage(input, { page });
      expect(decodeImage(output, { page })).toMatchObject({ width: original.width, height: original.height, data: original.data });
    }
  });
