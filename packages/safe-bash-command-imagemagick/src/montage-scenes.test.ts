import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { onTestFinished, expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

const gif = encodeImage({
  width: 1, height: 3, pageHeight: 1, pages: 3,
  data: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]),
  format: "gif", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: false
}, { format: "gif", pageHeight: 1 }).data;

  it.each([
    { options: [], input: "/trio.gif", hex: "ff000000ff000000ff" },
    { options: ["-scenes", "0"], input: "/trio.gif", hex: "ff000000ff000000ff" },
    { options: ["-scenes", "1"], input: "/trio.gif", hex: "ff000000ff000000ff" },
    { options: [], input: "/trio.gif[1]", hex: "00ff00" },
    { options: ["-scenes", "1"], input: "/trio.gif[1]", hex: "00ff00" }
  ])(`sync preserves GIF frame selection with $options and $input`, async ({ options, input, hex }) => {

    const files = new Map([["/trio.gif", gif]]);

    const args = ["-geometry", "1x1+0+0", "-tile", "x1", ...options, input, "-depth", "8", "rgb:-"];
    let output: Uint8Array;
    {
      const result = runMontageCliSync(args, files);
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      output = result.stdoutBytes!;
    }
    expect(Buffer.from(output).toString("hex")).toBe(hex);
  });

  it.each([[], ["-scenes", "4"], ["-scenes", "4-5"], ["-scenes", "1-2"]].map(options => ({ options })))(
    `sync preserves completed page numbering with trailing scene options $options`, async ({ options }) => {

      const files = new Map<string, Uint8Array>();
      const args = ["xc:red", "xc:blue", "-tile", "1x1", "-geometry", "+0+0", ...options, "/page-%02d.png"];
      {
        const result = runMontageCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      }

      const names = [...files.keys()];
      expect(names.sort()).toEqual(["/page-00.png", "/page-01.png"]);
      for (const [page, pixel] of [[255, 0, 0, 255], [0, 0, 255, 255]].entries()) {
        const name = `/page-0${page}.png`;
        const image = decodeImage(files.get(name)!);
        expect(image.format).toBe("png");
        expect([image.width, image.height]).toEqual([1, 1]);
        expect(Array.from(image.data)).toEqual(pixel);
      }
    }
  );

  it.each([
    { options: ["-scenes"], error: "missing argument for -scenes" },
    { options: ["-scenes", ""], error: "invalid argument '' for -scenes" },
    { options: ["-scenes", "banana"], error: "invalid argument 'banana' for -scenes" }
  ])(`sync rejects malformed scene options without replacing output: $options`, async ({ options, error }) => {
    const original = new Uint8Array([1, 2, 3]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map([["/sheet.rgb", original]]);
    await writeFuseFile(fs, "/sheet.rgb", original);
    const args = ["xc:red", "/sheet.rgb", ...options];

    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 1, stdout: "", stderr: `montage: ${error}\n` });
    expect(files.get("/sheet.rgb")).toEqual(original);
    expect(await readFuseFile(fs, "/sheet.rgb")).toEqual(original);
  });
