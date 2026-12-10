import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";

const tile = Buffer.from("P3\n3 2\n255\n255 0 0  0 255 0  0 0 255\n0 0 0  255 255 255  128 64 32\n");
// PNG pHYs: 3937 x 7874 pixels/meter, corresponding to 100 x 200 DPI.
const tagged = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAA9hAAAewgEw8YEEAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");

for (const mode of ["buffered", "retained", "sync", "identify", "magick"] as const) {
  it.each([
    { path: "/tile.ppm", bytes: tile, stdout: "0|0" },
    { path: "/tagged.png", bytes: tagged, stdout: "39.37|78.74" }
  ])(`exposes both FX resolution axes (${mode}): $path`, async ({ path, bytes, stdout }) => {
    const files = new Map([[path, bytes]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, path, bytes);
    const args = ["-format", "%[fx:resolution.x]|%[fx:resolution.y]", path];
    let result;
    if (mode === "sync") result = runIdentifyCliSync(args, files);
    else if (mode === "buffered" || mode === "retained") result = await runIdentifyCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
    else {
      const command = mode === "magick" ? createMagickCommand() : createIdentifyCommand();
      const argumentValues = createCommandArguments([...(mode === "magick" ? ["identify"] : []), ...args]);
      let output = "", stderr = "";
      const status = await command.execute({
        command: command.name, args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      result = { ...status, stdout: output, stderr };
    }
    expect(result).toEqual({ exitCode: 0, stdout, stderr: "" });
  });
}

for (const mode of ["buffered", "retained", "sync"] as const) {
  it("uses independent resolution axes in pixel FX arithmetic (" + mode + ")", async () => {
    const files = new Map([["/input.png", tagged]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.png", tagged);
    const args = ["/input.png", "-fx", "resolution.x/resolution.y", "/out.png"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const output = mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!;
    expect(Array.from(decodeImage(output).data)).toEqual([128, 128, 128, 255]);
  });
}
