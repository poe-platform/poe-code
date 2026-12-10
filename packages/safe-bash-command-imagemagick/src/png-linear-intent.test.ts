import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { makeChunk } from "../tests/png-chunk.js";
import { decodeImage, decodePngImage } from "@poe-code/image-ast";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";

// LibreOffice vcl/qa/cppunit/png/data/basn2c08.png, revision
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573: RGB8, gAMA=100000.
const source = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAABGdBTUEAAYagMeiWXwAAAEhJREFUeJzt1cEJADAMAkCF7JH9t3ITO0Qr9KH4zuErtA0EO4AKFPgcoO3kfUx4QIECD0qHH8KEBxQo8KB0OCOpQIG7cHejwAGCsfleD0DPSwAAAABJRU5ErkJggg==", "base64");

for (const route of ["sync", "async", "retained", "command"] as const) {
  it.each(["linear", "no-gamma", "srgb-gamma", "srgb-intent"])(`reports PNG intent without changing samples (${route}, %s)`, async variant => {
    const linear = variant === "linear";
    const bytes = linear ? source : Buffer.concat([source.subarray(0, 33),
      ...(variant === "no-gamma" ? [] : [makeChunk("gAMA", Uint8Array.of(0, 0, 177, 143))]),
      ...(variant === "srgb-intent" ? [makeChunk("sRGB", Uint8Array.of(3))] : []), source.subarray(49)]);
    const files = new Map<string, Uint8Array>([["/input.png", bytes]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", bytes);
    const run = async (command: "identify" | "magick", args: string[]) => {
      if (route === "sync") return command === "identify" ? runIdentifyCliSync(args, files) : runMagickCliSync(args, files);
      if (route !== "command") {
        const input = route === "async" ? files : { filesystem: fs, cwd: "/" };
        return command === "identify" ? runIdentifyCli(args, input) : runMagickCli(args, input);
      }
      const argumentValues = createCommandArguments(args);
      let stdout = "", stderr = "";
      const result = await (command === "identify" ? createIdentifyCommand() : createMagickCommand()).execute({
        command, args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write(data) { stdout += new TextDecoder().decode(data); } },
        stderr: { async write(data) { stderr += new TextDecoder().decode(data); } }
      });
      return { ...result, stdout, stderr };
    };
    for (const command of ["identify", "magick"] as const) {
      for (const ping of [[], ["-ping"]]) {
        const result = await run(command, [...(command === "magick" ? ["identify"] : []), ...ping, "-verbose", "/input.png"]);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stdout).toContain(`Rendering intent: ${linear ? "Undefined" : "Perceptual"}\n`);
        expect(result.stdout).toContain(`Colorspace: ${linear ? "RGB" : "sRGB"}\n`);
      }
    }
    const converted = await run("magick", ["/input.png", "-intent", "Relative", "/output.miff"]);
    expect(converted.exitCode, converted.stderr).toBe(0);
    const output = decodeImage(route === "command" || route === "retained" ? await readFuseFile(fs, "/output.miff") : files.get("/output.miff")!);
    expect(output.renderingIntent?.toLowerCase()).toBe("relative");
    expect(output.data).toEqual(decodePngImage(bytes).data);
  });
}
