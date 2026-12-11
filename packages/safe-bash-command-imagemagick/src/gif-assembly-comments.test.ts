import { readFileSync } from "node:fs";
import { decodeImage, readImageMetadata } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runConvertCli } from "./index.js";

for (const mode of ["buffered", "retained", "command"]) {
  for (const override of [false, true]) {
    it(`writes every PNG frame's comment into an assembled GIF (${mode}, override=${override})`, async () => {
      const files = new Map<string, Uint8Array>();
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      for (const [name, color] of [["a.png", "red"], ["b.png", "blue"]]) {
        const fixture = readFileSync(new URL(`./fixtures/gif-comment-${color}.png`, import.meta.url));
        files.set(name!, new Uint8Array(fixture));
        await writeFuseFile(fs, `/${name}`, fixture);
      }
      const args = ["a.png", "b.png", ...(override ? ["-set", "comment", "marker"] : []), "out.gif"];
      const result = mode === "command" ? await createMagickCommand().execute({
        command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { write: async () => {} }, stderr: { write: async () => {} }
      }) : await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
      expect(result).toMatchObject({ exitCode: 0 });
      const output = mode === "buffered" ? files.get("out.gif")! : await readFuseFile(fs, "/out.gif");
      expect(readImageMetadata(output).pages).toBe(2);
      for (const page of [0, 1]) {
        const frame = decodeImage(output, { page });
        expect(frame).toMatchObject({ width: 3, height: 2, properties: { comment: override ? "marker" : page === 0 ? "Alice" : "Bob" } });
        expect(Array.from(frame.data.slice(0, 4))).toEqual(page === 0 ? [255, 0, 0, 255] : [0, 0, 255, 255]);
      }
    });
  }
}
