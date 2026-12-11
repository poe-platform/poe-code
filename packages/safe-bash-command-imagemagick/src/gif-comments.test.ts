import { readImageMetadata } from "@poe-code/image-ast";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runConvertCli } from "./index.js";

for (const mode of ["buffered", "retained", "command"]) {
  for (const strip of [false, true]) {
    it(`uses the last GIF comment extension (${mode}, strip=${strip})`, async () => {
      const fixture = readFileSync(new URL("./fixtures/gif-comment-source.gif", import.meta.url));
      const offset = 13 + ((fixture[10]! & 128) ? 3 * (1 << ((fixture[10]! & 7) + 1)) : 0);
      const extensions = Uint8Array.of(33, 254, 5, ...new TextEncoder().encode("first"), 0, 33, 254, 3, ...new TextEncoder().encode("sec"), 3, ...new TextEncoder().encode("ond"), 0);
      const bytes = new Uint8Array(fixture.length + extensions.length);
      bytes.set(fixture.subarray(0, offset));
      bytes.set(extensions, offset);
      bytes.set(fixture.subarray(offset), offset + extensions.length);
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/labels.gif", bytes);
      const files = new Map([["labels.gif", bytes]]);
      const args = ["labels.gif", ...(strip ? ["-strip"] : []), "out.gif"];
      const result = mode === "command" ? await createMagickCommand().execute({
        command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { write: async () => {} }, stderr: { write: async () => {} }
      }) : await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
      expect(result).toMatchObject({ exitCode: 0 });
      const output = mode === "buffered" ? files.get("out.gif")! : await readFuseFile(fs, "/out.gif");
      const commentsByFrame = Array.from({ length: readImageMetadata(output).pages ?? 1 }, (_, page) => (readImageMetadata(output, { page }).properties?.comment ?? "") + ";").join("");
      expect(commentsByFrame).toBe(strip ? ";;" : "second;;");
    });
  }
  for (const [selection, comments] of [["[0]", "Alice;"], ["[1]", "Bob;"], ["", "Alice;Bob;"]]) {
    it(`preserves GIF comments on ${selection || "all frames"} (${mode})`, async () => {
      const fixture = readFileSync(new URL("./fixtures/gif-comment-labels.gif", import.meta.url));
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/labels.gif", fixture);
      const files = new Map([["labels.gif", new Uint8Array(fixture)]]);
      const args = [`labels.gif${selection}`, "out.gif"];
      const result = mode === "command" ? await createMagickCommand().execute({
        command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { write: async () => {} }, stderr: { write: async () => {} }
      }) : await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
      expect(result).toMatchObject({ exitCode: 0 });
      const output = mode === "buffered" ? files.get("out.gif")! : await readFuseFile(fs, "/out.gif");
      const commentsByFrame = Array.from({ length: readImageMetadata(output).pages ?? 1 }, (_, page) => (readImageMetadata(output, { page }).properties?.comment ?? "") + ";").join("");
      expect(commentsByFrame).toBe(comments);
    });
  }
}
