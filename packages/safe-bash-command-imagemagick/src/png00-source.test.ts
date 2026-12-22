import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCliSync } from "./index.js";
import cases from "./fixtures/png00.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-35 Q16-HDRI results for authored 3x2 PNGs.
// Compare storage and decoded samples, allowing equivalent palette order/compression.
for (const mode of ["buffered", "sync", "retained"] as const)
for (const destination of mode === "sync" ? ["file"] : ["file", "stdout", "write"]) {
  it.each(mode === "sync" || destination !== "file" ? cases.slice(0, 3) : cases)(`preserves PNG00 source layout: $name (${mode}, ${destination})`, async reference => {
    const input = new Uint8Array(Buffer.from(reference.input, "hex"));
    const files = new Map<string, Uint8Array>([["/input.png", input]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    if (mode === "retained") await writeFuseFile(fs, "/input.png", input);
    const args = destination === "stdout" ? [...reference.args.slice(0, -1), "png00:-"]
      : destination === "write" ? [...reference.args.slice(0, -1), "-write", reference.args.at(-1)!, "null:"] : reference.args;
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = destination === "stdout" ? result.stdoutBytes! : mode === "retained" ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!;
    expect(Array.from(output.subarray(24, 26))).toEqual([reference.depth, reference.color]);
    const decoded = decodeImage(output);
    expect((decoded.pngPalette?.bytes.length ?? 0) / 3).toBe(reference.paletteEntries);
    expect(decoded.pngPalette?.transparency ? Buffer.from(decoded.pngPalette.transparency).toString("hex") : null).toBe(reference.transparency);
    expect(Array.from(decoded.data16 ?? Uint16Array.from(decoded.data, value => value * 257))).toEqual(reference.pixels);
    expect(mode === "retained" ? await readFuseFile(fs, "/input.png") : files.get("/input.png")).toEqual(input);
  });
}
