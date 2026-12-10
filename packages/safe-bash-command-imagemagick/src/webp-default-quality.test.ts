import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Pillow docs/handbook/masked_hopper.webp, commit 9990410f002fe8e8667511e53f7454d71cb8fbda.
const input = Buffer.from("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", "base64");

for (const mode of ["command", "retained", "buffered", "sync"] as const) {
  for (const pattern of [false, true]) it(`${mode} (scene pattern=${pattern}): defaults unknown WebP quality to 75 and inherits known source quality`, async () => {
    for (const source of [input, encodeImage(decodeImage(input), { format: "jpeg", quality: 67 }).data]) {
      const expectedQuality = decodeImage(source).quality || 75;
      const outputs: Uint8Array[] = [];
      for (const quality of [undefined, expectedQuality, 92, 20]) {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in", source);
        const files = new Map([["in", source]]);
        const argv = ["in", ...(quality === undefined ? [] : ["-quality", String(quality)]), "-write", pattern ? "copy-%d.webp" : "copy.webp", pattern ? "out-%d.webp" : "out.webp"];
        const argumentValues = createCommandArguments(argv);
        let stderr = "";
        const result = mode === "command" ? await createMagickCommand().execute({
          command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }) : mode === "sync" ? runMagickCliSync(argv, files)
          : await runMagickCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode, "stderr" in result ? result.stderr : stderr).toBe(0);
        const read = async (path: string) => mode === "command" || mode === "retained" ? readFuseFile(fs, `/${path}`) : files.get(path)!;
        const output = await read(pattern ? "out-0.webp" : "out.webp");
        expect(await read(pattern ? "copy-0.webp" : "copy.webp")).toEqual(output);
        expect(decodeImage(output)).toMatchObject({ width: 128, height: 128 });
        outputs.push(output);
      }
      expect(outputs[0]).toEqual(outputs[1]);
      expect(outputs[0]).not.toEqual(outputs[2]);
      expect(outputs[2]).not.toEqual(outputs[3]);
    }
  });
}
