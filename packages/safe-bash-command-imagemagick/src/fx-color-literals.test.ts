import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

for (const mode of ["buffered", "retained", "sync", "command"] as const) {
  it.each([
    ["#00ff00", "srgb(0,255,0)"],
    ["#0f0", "srgb(0,255,0)"],
    ["rgb(1,2,3)", "srgb(1,2,3)"],
    ["gray(50%)", "srgb(50%,50%,50%)"],
    ["hsl(120,100%,50%)", "srgb(0,255,0)"],
    ["RGB (0, 255, 0)", "srgb(0,255,0)"],
    ["lime", "srgb(0,255,0)"],
    ["DodgerBlue", "srgb(30,144,255)"],
  ])(`${mode}: formats literal pixel color %s`, async (expression, stdout) => {
    const args = ["xc:red", "-format", `%[pixel:${expression}]`, "info:"];
    let output = "", stderr = "";
    const argumentValues = createCommandArguments(args);
    const fixtureFs1 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs1.destroy());
    const fixtureFs2 = createMemoryFuseFileSystem();
onTestFinished(() => fixtureFs2.destroy());
const result = mode === "command" ? await createMagickCommand().execute({
      command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: (fixtureFs1),
      stdin: (async function* () {})(), stdout: { async write(data) { output += typeof data === "string" ? data : new TextDecoder().decode(data); } },
      stderr: { async write(data) { stderr += typeof data === "string" ? data : new TextDecoder().decode(data); } },
      signal: new AbortController().signal, registerCleanup() {},
    }) : mode === "sync" ? runConvertCliSync(args, new Map())
      : await runConvertCli(args, mode === "retained" ? { filesystem: (fixtureFs2), cwd: "/" } : new Map());
    if ("stdout" in result) { output = result.stdout; stderr = result.stderr; }
    expect({ exitCode: result.exitCode, stderr, stdout: output }).toEqual({ exitCode: 0, stderr: "", stdout });
  });

  it.each([
    ["i<w/2 ? rgb(0,255,0) : blue", "RGB", [0, 255, 0, 255, 0, 0, 255, 255]],
    ["u*#808080", "RGB", [128, 0, 0, 255, 128, 0, 0, 255]],
    ["gray(50%)", "RGB", [128, 128, 128, 255, 128, 128, 128, 255]],
    ["hsl(120,100%,50%)", "RGB", [0, 255, 0, 255, 0, 255, 0, 255]],
    ["rgba(0,255,0,0.5)", "RGBA", [0, 255, 0, 128, 0, 255, 0, 128]],
    ["#00ff0080", "RGBA", [0, 255, 0, 128, 0, 255, 0, 128]],
    ["rgb(0,255,0)", "G", [255, 255, 0, 255, 255, 255, 0, 255]],
    ["rgb(100%,0%,0%)*(3%2)", "RGB", [255, 0, 0, 255, 255, 0, 0, 255]],
    ["#000100020003*65535/255", "RGB", [1, 2, 3, 255, 1, 2, 3, 255]],
    ["max(#800000,0)", "RGB", [128, 0, 0, 255, 128, 0, 0, 255]],
    ["i<w/2 ? lime : blue", "RGB", [0, 255, 0, 255, 0, 0, 255, 255]],
    ["#12", "RGB", null], ["#gg0000", "RGB", null],
    ["rgb(1,2,3", "RGB", null], ["rgb(1,2,3)+", "RGB", null],
    ["rgb(1,2,3).r", "RGB", null],
  ] as const)(`${mode}: evaluates color literal %s with %s channels`, async (expression, channels, expected) => {
    const sentinel = new TextEncoder().encode("keep");
    const files = new Map([["out.png", sentinel]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/out.png", sentinel);
    const args = ["-size", "2x1", "xc:red", "-alpha", "set", "-channel", channels, "-fx", expression, "+channel", "-depth", "8", "out.png"];
    const argumentValues = createCommandArguments(args);
    const result = mode === "command" ? await createMagickCommand().execute({
      command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
      signal: new AbortController().signal, registerCleanup() {},
    }) : mode === "sync" ? runConvertCliSync(args, files)
      : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
    const output = mode === "retained" || mode === "command" ? await readFuseFile(filesystem, "/out.png") : files.get("out.png")!;
    expect(result.exitCode).toBe(expected ? 0 : 1);
    expect(expected ? Array.from(decodeImage(output).data) : output).toEqual(expected ?? sentinel);
  });
}
