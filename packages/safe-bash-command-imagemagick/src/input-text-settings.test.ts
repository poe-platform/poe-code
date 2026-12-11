import { readImageMetadata } from "@poe-code/image-ast";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runConvertCli, runMogrifyCli } from "./index.js";

const references: Record<string, string> = {
  "-comment prefix input.png": "2x1|prefix|old-label|old-code",
  "input.png -comment post": "2x1|old-note|old-label|old-code",
  "-comment prefix input.png -set comment changed": "2x1|changed|old-label|old-code",
  "-comment %wx%h input.png": "2x1|2x1|old-label|old-code",
  "-comment first input.png -comment second input.png -delete 0": "2x1|second|old-label|old-code",
  "-label prefix input.png": "2x1|old-note|prefix|old-code",
  "input.png -label post": "2x1|old-note|old-label|old-code",
  "-label prefix input.png -set label changed": "2x1|old-note|changed|old-code",
  "-label %wx%h input.png": "2x1|old-note|2x1|old-code",
  "-label first input.png -label second input.png -delete 0": "2x1|old-note|second|old-code"
};

for (const mode of ["buffered", "retained", "command"]) {
  for (const property of ["comment", "label"]) {
    for (const options of [
      [`-${property}`, "prefix", "input.png"],
      ["input.png", `-${property}`, "post"],
      [`-${property}`, "prefix", "input.png", "-set", property, "changed"],
      [`-${property}`, "%wx%h", "input.png"],
      [`-${property}`, "first", "input.png", `-${property}`, "second", "input.png", "-delete", "0"],
    ]) {
      it(`${mode}: ${options.join(" ")}`, async () => {
        const fixture = readFileSync(new URL("./fixtures/property-source.png", import.meta.url));
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/input.png", fixture);
        const files = new Map([["input.png", new Uint8Array(fixture)]]);
        const args = [...options, "output.png"];
        const result = mode === "command" ? await createMagickCommand().execute({
          command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { write: async () => {} }, stderr: { write: async () => {} }
        }) : await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0 });
        const output = mode === "buffered" ? files.get("output.png")! : await readFuseFile(fs, "/output.png");
        const metadata = readImageMetadata(output);
        expect(`${metadata.width}x${metadata.height}|${["comment", "label", "asset"].map(key => metadata.properties?.[key] ?? "").join("|")}`).toBe(references[options.join(" ")]);
      });
    }
  }
}

for (const retained of [false, true]) {
  it(`applies input text settings through mogrify (retained=${retained})`, async () => {
    const fixture = readFileSync(new URL("./fixtures/property-red.png", import.meta.url));
    const files = new Map([["input.png", new Uint8Array(fixture)]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", fixture);
    expect(await runMogrifyCli(["-comment", "note", "-label", "title", "input.png"], retained ? { filesystem: fs, cwd: "/" } : files)).toMatchObject({ exitCode: 0 });
    const output = retained ? await readFuseFile(fs, "/input.png") : files.get("input.png")!;
    expect(readImageMetadata(output).properties).toMatchObject({ comment: "note", label: "title" });
  });
}
