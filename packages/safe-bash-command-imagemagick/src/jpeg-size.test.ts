import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { decodeImage } from "@poe-code/image-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";
import source from "./jpeg-resize-cases.json" with { type: "json" };
import cases from "./jpeg-size-cases.json" with { type: "json" };

// ImageMagick 7.1.2-31, libjpeg-turbo scaled IDCT, grayscale source.
for (const api of ["command", "sync", "async", "retained"] as const) {
  it(`applies JPEG size hints at read time through ${api}`, async () => {
    const bytes = Buffer.from(source.jpeg, "base64");
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map([["in.jpg", bytes]]);
    await writeFuseFile(fs, "/in.jpg", bytes);
    for (const sample of cases) {
      for (const control of ["hint", "clear", "late"]) {
        const setting = ["-define", `jpeg:size=${sample.geometry}`];
        const args = ["-define", "jpeg:fancy-upsampling=off", ...(control === "late" ? ["in.jpg", ...setting] : [...setting, ...(control === "clear" ? ["+define", "jpeg:size"] : []), "in.jpg"]), "PNG24:out.png"];
        let stderr = "";
        const result = api === "command" ? await createMagickCommand().execute({
          command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
          stdin: (async function* () {})(), signal: new AbortController().signal, registerCleanup() {},
          stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }) : api === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, api === "retained" ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode, "stderr" in result ? result.stderr : stderr).toBe(0);
        const image = decodeImage(api === "retained" || api === "command" ? await readFuseFile(fs, "/out.png") : files.get("out.png")!);
        expect([image.width, image.height], `${control}: ${sample.geometry}`).toEqual(control === "hint" ? [sample.width, sample.height] : [128, 16]);
        const expected = Buffer.from(control === "hint" ? sample.rgba : source.identity, "base64");
        expect(Math.max(...image.data.map((v, i) => Math.abs(v - expected[i]!))), sample.geometry).toBeLessThanOrEqual(1);
      }
    }
  });
}

const colorSource: { baseline: string; progressive: string; on: string; off: string }[] = JSON.parse(readFileSync(new URL("../../image-ast/src/codecs/jpeg-upsampling-cases.json", import.meta.url), "utf8"));
import colorCases from "./jpeg-size-color-cases.json" with { type: "json" };
for (const api of ["sync", "retained"] as const) {
  it(`scales baseline and progressive chroma through ${api}`, async () => {
    for (const sample of colorCases) {
      const bytes = Buffer.from(colorSource[sample.source]![sample.kind as "baseline" | "progressive"], "base64");
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      const files = new Map([["in.jpg", bytes]]);
      await writeFuseFile(fs, "/in.jpg", bytes);
      const args = ["-define", `jpeg:size=${sample.geometry}`, "-define", `jpeg:fancy-upsampling=${sample.fancy}`, "in.jpg", "PNG24:out.png"];
      const result = api === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, { filesystem: fs, cwd: "/" });
      expect(result.exitCode, result.stderr).toBe(0);
      const image = decodeImage(api === "retained" ? await readFuseFile(fs, "/out.png") : files.get("out.png")!);
      expect([image.width, image.height]).toEqual([sample.width, sample.height]);
      const expected = Buffer.from(sample.rgba, "base64");
      expect(Math.max(...image.data.map((v, i) => Math.abs(v - expected[i]!))), JSON.stringify({ ...sample, rgba: undefined })).toBeLessThanOrEqual(2);
    }
  });
}

it("enforces the pixel limit on an enlarged JPEG decode", () => {
  expect(() => decodeImage(Buffer.from(source.jpeg, "base64"), {
    jpegSize: { width: 256, height: 32 }, limitInputPixels: 3000
  })).toThrow("Input image exceeds pixel limit");
});
