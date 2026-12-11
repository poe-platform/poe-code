import { readImageMetadata, decodeImage } from "@poe-code/image-ast";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runConvertCli } from "./index.js";

for (const extension of ["png", "jpg", "gif", "tiff"]) {
  for (const mode of ["buffered", "retained", "command"]) {
    for (const operation of [[], ["-flop"], ["-strip"]]) {
      it(`writes expanded properties to ${extension} through ${mode} after ${operation.join(" ")}`, async () => {
        const fixture = readFileSync(new URL(`./fixtures/set-property.${extension}`, import.meta.url));
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/input", fixture);
        const files = new Map([["/input", new Uint8Array(fixture)]]);
        const outputPath = `/output.${extension}`;
        const edits = ["-set", "comment", "width=%w", "-set", "label", "%[comment]-label", "-set", "asset", "new-code"];
        const args = ["/input", ...operation, ...edits, outputPath];
        if (mode === "command") {
          expect(await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { write: async () => {} }, stderr: { write: async () => {} }
          })).toMatchObject({ exitCode: 0 });
        } else {
          expect(await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files))
            .toEqual({ exitCode: 0, stdout: "", stderr: "" });
        }
        const output = mode === "buffered" ? files.get(outputPath)! : await readFuseFile(fs, outputPath);
        const properties = readImageMetadata(output).properties;
        expect((extension === "png" ? ["comment", "label", "asset"] : ["comment"]).map(key => properties?.[key] ?? "").join("|")).toBe(extension === "png" ? operation.includes("-strip") ? "||" : "width=2|width=2-label|new-code" : "width=2");
      });
    }
  }
}

for (const mode of ["buffered", "retained", "command"]) {
  it(`expands property names against the current image through ${mode}`, async () => {
    const fixture = readFileSync(new URL("./fixtures/set-property-name.png", import.meta.url));
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", fixture);
    await writeFuseFile(fs, "/output.png", new TextEncoder().encode("keep"));
    const files = new Map([["/input.png", new Uint8Array(fixture)], ["/output.png", new TextEncoder().encode("keep")]]);
    const edits = ["-set", "%[note]", "copied", "-set", "note", "updated", "-set", "%[note]", "%[original]-%w", "-set", "label", "%[updated]"];
    const args = ["/input.png", ...edits, "/output.png"];
    if (mode === "command") {
      expect(await createMagickCommand().execute({
        command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { write: async () => {} }, stderr: { write: async () => {} }
      })).toMatchObject({ exitCode: 0 });
    } else {
      expect(await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files))
        .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    }
    const output = mode === "buffered" ? files.get("/output.png")! : await readFuseFile(fs, "/output.png");
    expect(readImageMetadata(output).properties).toMatchObject({ original: "copied", updated: "copied-3", label: "copied-3" });
    expect(Buffer.from(output).includes(Buffer.from("%[note]"))).toBe(false);
    expect(Array.from(decodeImage(output).data)).toEqual(Array.from({ length: 6 }, () => [200, 89, 30, 255]).flat());
  });
}
