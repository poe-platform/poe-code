import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli } from "./index.js";

// libpng/contrib/testpngs/palette-8-tRNS.png from ArtifexSoftware/ghostpdl
// aa5e4d93b223eb4193e3d846a53cf0182aa8752e; 256 colors, 255 tRNS entries.
const input = readFileSync(new URL("../../image-ast/src/fixtures/palette-8-tRNS.png", import.meta.url));
const image = decodeImage(input);

for (const retained of [false, true]) {
  it.each([false, true])(`matches native explicit indexed opacity, retained=${retained}, rgba=%s`, async rgba => {
    const source = rgba ? encodeImage(image, { format: "png", pngCoder: "png32" }).data : input;
    const original = Uint8Array.from(source);
    for (const mode of ["indexed", "png8", "normal"] as const) {
      const args = ["/input.png", ...(mode === "indexed" ? ["-define", "png:color-type=3"] : []), mode === "png8" ? "PNG8:-" : "png:-"];
      let bytes: Uint8Array;
      if (retained) {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/input.png", source);
        const output: Uint8Array[] = [], errors: Uint8Array[] = [];
        const result = await createMagickCommand().execute({
          command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { async write(chunk) { output.push(chunk.slice()); } },
          stderr: { async write(chunk) { errors.push(chunk.slice()); } }
        });
        expect(result.exitCode).toBe(0);
        expect(Buffer.concat(errors).toString()).toBe("");
        expect(await readFuseFile(fs, "/input.png")).toEqual(original);
        bytes = Buffer.concat(output);
      } else {
        const result = await runConvertCli(args, new Map([["/input.png", source]]));
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        bytes = result.stdoutBytes!;
      }
      const decoded = decodeImage(bytes);
      if (mode === "indexed") {
        expect([bytes[24], bytes[25]]).toEqual([8, 3]);
        expect(decoded.pngPalette?.bytes.length).toBe(768);
        expect(decoded.pngPalette?.transparency).toBeUndefined();
        expect(decoded.data).toEqual(image.data.map((value, i) => i % 4 === 3 ? 255 : value));
      } else if (mode === "normal") expect(decoded.data).toEqual(image.data);
      else {
        const expected = image.data.slice();
        for (let i = 0; i < expected.length; i += 4) {
          if (expected[i + 3]! < 128) expected.set([255, 255, 255, 0], i);
          else expected[i + 3] = 255;
        }
        expect(decoded.data).toEqual(expected);
      }
      expect(Uint8Array.from(source)).toEqual(original);
    }
  });
}
