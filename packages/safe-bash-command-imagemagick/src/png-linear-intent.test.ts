import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { gammaChunk, makeChunk } from "../../image-ast/src/codecs/png-chunks.js";
import { decodePngImage } from "../../image-ast/src/codecs/png.js";
import { decodeMiffImage } from "../../image-ast/src/codecs/miff-input.js";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";

// LibreOffice vcl/qa/cppunit/png/data/basn2c08.png, revision
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573: RGB8, gAMA=100000.
const source = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAABGdBTUEAAYagMeiWXwAAAEhJREFUeJzt1cEJADAMAkCF7JH9t3ITO0Qr9KH4zuErtA0EO4AKFPgcoO3kfUx4QIECD0qHH8KEBxQo8KB0OCOpQIG7cHejwAGCsfleD0DPSwAAAABJRU5ErkJggg==", "base64");

for (const route of ["sync", "async", "retained", "command"] as const) {
  it.each(["linear", "no-gamma", "srgb-gamma", "srgb-intent"])(`reports PNG intent without changing samples (${route}, %s)`, async variant => {
    const linear = variant === "linear";
    const bytes = linear ? source : Buffer.concat([source.subarray(0, 33),
      ...(variant === "no-gamma" ? [] : [gammaChunk(0.45455)]),
      ...(variant === "srgb-intent" ? [makeChunk("sRGB", Uint8Array.of(3))] : []), source.subarray(49)]);
    const files = new Map<string, Uint8Array>([["/input.png", bytes]]);
    const fs = new MemoryFileSystem();
    await fs.writeFile("/input.png", bytes);
    const run = async (command: "identify" | "magick", args: string[]) => {
      if (route === "sync") return command === "identify" ? runIdentifyCliSync(args, files) : runMagickCliSync(args, files);
      if (route !== "command") {
        const input = route === "async" ? files : { filesystem: fs, cwd: "/" };
        return command === "identify" ? runIdentifyCli(args, input) : runMagickCli(args, input);
      }
      const argumentValues = createCommandArguments(args);
      let stdout = "", stderr = "";
      const result = await (command === "identify" ? createIdentifyCommand() : createMagickCommand()).execute({
        command, args: argumentValues.args, argumentValues, fs, cwd: "/", env: {}, signal: new AbortController().signal,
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
    const output = decodeMiffImage(route === "command" || route === "retained" ? await fs.readFile("/output.miff") : files.get("/output.miff")!);
    expect(output.renderingIntent?.toLowerCase()).toBe("relative");
    expect(output.data).toEqual(decodePngImage(bytes).data);
  });
}
