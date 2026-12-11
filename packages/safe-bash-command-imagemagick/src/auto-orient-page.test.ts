import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runConvertCli } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI page transforms and exact pixels.
const references = JSON.parse(readFileSync(new URL("./fixtures/auto-orient-page.json", import.meta.url), "utf8"));

for (const mode of ["buffered", "retained", "command"]) {
  for (const page of [undefined, "10x12+2+3", "10x12-2-3"]) {
    it.each([0, 1, 2, 3, 4, 5, 6, 7, 8])(`auto-orients EXIF %s pixels and page ${page} (${mode})`, async orientation => {
      const image = sharp(Uint8Array.from([10, 50, 100, 150, 200, 245].flatMap(value => [value, value, value])),
        { raw: { width: 3, height: 2, channels: 3 } });
      const input = await (orientation ? image.withMetadata({ orientation }) : image).jpeg({ quality: 100 }).toBuffer();
      const options = [...(page ? ["-repage", page] : []), "-auto-orient"];
      const expected = references[String(page)][orientation];
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      const files = new Map([["/input.jpg", input]]);
      await writeFuseFile(fs, "/input.jpg", input);
      const args = ["/input.jpg", ...options, "/output.png"];
      const result = mode === "command" ? await createMagickCommand().execute({ command: "magick",
        args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { write: async () => {} }, stderr: { write: async () => {} } })
        : await runConvertCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
      expect(result).toMatchObject({ exitCode: 0 });
      const output = decodeImage(mode === "buffered" ? files.get("/output.png")! : await readFuseFile(fs, "/output.png"));
      expect(output).toMatchObject({ width: expected.width, height: expected.height, data: new Uint8Array(expected.pixels) });
      expect(output.orientation).toBe(expected.orientation);
      expect(output.virtualCanvas).toEqual(expected.virtualCanvas);
    });
  }
}
