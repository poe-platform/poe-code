import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

const directory = "packages/safe-bash-command-imagemagick/src/fixtures/image-ast/cmyk-jpeg-tiff/";
const lossless = decodeImage(readFileSync(directory + "lossless.tif"));
const small = decodeImage(readFileSync(directory + "small.png"));

for (const source of ["strip.tif", "lossless.tif"]) {
  for (const resize of [false, true]) {
    it.each(["sync", "buffered", "retained"] as const)(`converts ${source} with native CMYK colors (resize=${resize}, %s)`, async mode => {
      const input = readFileSync(directory + source);
      const files = new Map<string, Uint8Array>([["/in.tif", input]]);
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/in.tif", input);
      const args = ["/in.tif", ...(resize ? ["-colorspace", "sRGB", "-resize", "50%"] : []), "/out.png"];
      if (mode === "retained") {
        const argumentValues = createCommandArguments(args);
        let stderr = "";
        const result = await createMagickCommand().execute({
          command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        expect({ ...result, stderr }).toEqual({ exitCode: 0, stderr: "" });
      } else {
        const result = mode === "sync" ? runConvertCliSync(args, files) : await runConvertCli(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      }
      const output = decodeImage(mode === "retained" ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!);
      const expected = resize ? small : lossless;
      expect([output.width, output.height]).toEqual([expected.width, expected.height]);
      const mse = output.data.reduce((sum, value, i) => sum + (value - expected.data[i]!) ** 2, 0) / output.data.length;
      expect(Math.sqrt(mse)).toBeLessThan(1);
      if (!resize) {
        expect(output.data).toEqual(expected.data);
        const inkArgs = ["/in.tif", "-depth", "8", "cmyk:/inks"];
        const result = mode === "sync" ? runConvertCliSync(inkArgs, files) : await runConvertCli(inkArgs, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const inks = mode === "retained" ? await readFuseFile(fs, "/inks") : files.get("/inks")!;
        const expectedInks = Uint8Array.from(lossless.hueSamples!, value => Math.round(value * 255));
        expect(inks).toEqual(expectedInks);
      }
    });
  }
}
