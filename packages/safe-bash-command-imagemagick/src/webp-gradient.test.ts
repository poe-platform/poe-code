import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, createConvertCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["magick", "convert", "buffered", "retained", "sync"] as const) {
  it(`uses the deblocked WebP encoder for the radial gradient (${mode})`, async () => {
    const input = readFileSync(new URL("../../image-ast/src/fixtures/webp/radial-gradient.png", import.meta.url));
    const source = decodeImage(input);
    const expected = encodeImage(source, { format: "webp", quality: 75, lossless: false }).data;
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.png", input);
    const files = new Map<string, Uint8Array>([["/in.png", input]]);
    for (const quality of [[], ["-quality", "75"]]) {
      const argv = ["/in.png", ...quality, "/out.webp"];
      const argumentValues = createCommandArguments(argv);
      const command = mode === "magick" || mode === "convert";
      const result = command ? await (mode === "magick" ? createMagickCommand() : createConvertCommand()).execute({
        command: mode, args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write() {} }
      }) : mode === "sync" ? runMagickCliSync(argv, files)
        : await runMagickCli(argv, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
      expect(result.exitCode).toBe(0);
      const output = command || mode === "retained" ? await readFuseFile(filesystem, "/out.webp") : files.get("/out.webp")!;
      expect(output).toEqual(expected);
    }
  });
}
