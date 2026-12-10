import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";

// ExifTool QuickTime.heic metadata fixture (commit 3d7a0538324e9b04aa8930201b007009491321d2).
// Both image payloads contain literal <dummy image data>.
const invalid = readFileSync(new URL("./fixtures/invalid-pixels.heic", import.meta.url));
const valid = new TextEncoder().encode("P3\n1 1\n255\n64 128 192\n");

for (const mode of ["command", "sync", "buffered", "retained"] as const) {
  for (const options of [[], ["+ping"], ["-ping", "+ping"], ["+ping", "-ping"], ["-format", "%w"], ["+ping", "-format", "%w"], ["-ping", "+ping", "-format", "%w"],
    ["-format", "%m|%w|%h|%[profiles]"], ["-ping", "-format", "%w"], ["+ping", "-ping", "-format", "%w"],
    ["-verbose"], ["-format", "%[fx:mean]"]]) {
    for (const good of [false, true]) it(`validates identify pixels (${mode}, ${options.join(" ")}, valid=${good})`, async () => {
      const bytes = good ? valid : invalid, files = new Map([["/input.heic", bytes]]);
      const filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      await writeFuseFile(filesystem, "/input.heic", bytes);
      const args = [...options, "/input.heic"], argumentValues = createCommandArguments(args);
      let stdout = "", stderr = "";
      const result = mode === "command" ? { ...await createIdentifyCommand().execute({
        command: "identify", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }), stdout, stderr } : mode === "sync" ? runIdentifyCliSync(args, files)
        : await runIdentifyCli(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
      const metadataOnly = options.length === 0 || options.lastIndexOf("-ping") > options.lastIndexOf("+ping");
      if (good || metadataOnly) {
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).not.toBe("");
        if (!good && options.includes("-format")) expect(result.stdout).toBe("1596");
      } else {
        expect(result.exitCode).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).not.toBe("");
      }
    });
  }
}

for (const mode of ["sync", "buffered", "retained"] as const) for (const orient of [false, true]) {
  it(`preserves destinations on invalid HEIC conversion (${mode}, orient=${orient})`, async () => {
    const previous = new TextEncoder().encode("keep"), files = new Map([["/input.heic", invalid], ["/output.png", previous]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
    const args = ["/input.heic", ...(orient ? ["-auto-orient"] : []), "/output.png"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
    expect(result.exitCode).toBe(1);
    expect(files.get("/output.png")).toEqual(previous);
    expect(await readFuseFile(filesystem, "/output.png")).toEqual(previous);
  });
}
