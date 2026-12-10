import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import { onTestFinished, expect, it } from "vitest";
import {decodeImage} from "@poe-code/image-ast/portable";

import {createCommandArguments} from "safe-bash-contracts/command";
import {createMagickCommand, runMagickCli, runMagickCliSync} from "./index.js";

// exiftool/exiftool 3d7a0538324e9b04aa8930201b007009491321d2, t/images/GeoTiff.tif.
const original = readFileSync(new URL("./fixtures/geotiff-palette.tif", import.meta.url));
it("uses the unchanged upstream GeoTIFF", () => {
  expect(createHash("sha256").update(original).digest("hex")).toBe("21a96e69afa8d01c6b79fa34a9c4697540854b0bed20efdf5b207b2a6bf4e1e3");
});

for (const mode of ["command", "sync", "buffered", "retained"] as const) {
  for (const type of [[], ["-type", "Palette"]]) for (const control of ["original", "one-index", "palette", "rounded"] as const) {
    it(`retains TIFF palette colors through ${mode}, ${control}, ${type.join(" ")}`, async () => {
      const bytes = new Uint8Array(original), view = new DataView(bytes.buffer);
      if (control === "one-index") bytes[2060] = 1;
      if (control === "palette" || control === "rounded") for (let i = 0; i < 600; i++) bytes[2060 + i] = i % 256;
      if (control === "rounded") for (let i = 0; i < 768; i++) view.setUint16(524 + i * 2, Math.round(view.getUint16(524 + i * 2) / 257) * 257);
      const expected = Array.from(bytes.subarray(2060, 2660)).flatMap(index => [0, 1, 2].map(channel => view.getUint16(524 + (channel * 256 + index) * 2)).concat(65535));
      if (control === "one-index") expect(expected.slice(0, 4)).toEqual([64923, 65147, 64899, 65535]);
      for (const [format, depth] of [["rgba", 16], ["png", 16], ["tiff", 16], ["tiff", undefined], ["rgba", 8], ["png", 8], ["tiff", 8]] as const) {
        const files = new Map([["/in.tif", bytes]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.tif", bytes);
        const args = ["/in.tif", ...type, ...(depth === undefined ? [] : ["-depth", String(depth)]), `${format}:/out`];
        const argumentValues = createCommandArguments(args);
        let stderr = "";
        const result = mode === "command" ? await createMagickCommand().execute({
          command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: {async write() {}}, stderr: {async write(chunk) {stderr += new TextDecoder().decode(chunk);}}
        }) : mode === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, mode === "retained" ? {filesystem: fs, cwd: "/"} : files);
        expect(result).toMatchObject({exitCode: 0});
        expect(stderr).toBe("");
        const output = mode === "command" || mode === "retained" ? await readFuseFile(fs, "/out") : files.get("/out")!;
        const decoded = format === "rgba" ? undefined : decodeImage(output);
        const actual = decoded ? depth === 8 ? decoded.data : decoded.data16 ?? Uint16Array.from(decoded.data, value => value * 257) : depth === 8 ? output : new Uint16Array(output.buffer, output.byteOffset, output.byteLength / 2);
        expect(Array.from(actual ?? []), `${format}, depth=${depth}`).toEqual(depth === 8 ? expected.map(value => Math.round(value / 257)) : expected);
      }
    });
  }
}

for (const mode of ["sync", "buffered", "retained"] as const) {
  it.each([
    ["-colors", "256"],
    ["-type", "PaletteAlpha"],
    ["-type", "TrueColor", "-type", "Palette"]
  ])(`still quantizes indexed TIFF for %j through ${mode}`, async (...options) => {
    const bytes = new Uint8Array(original);
    bytes[2060] = 1;
    const files = new Map([["/in.tif", bytes]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.tif", bytes);
    for (const [path, operations] of [["/before", []], ["/after", options]] as const) {
      const args = ["/in.tif", ...operations, "-depth", "16", `rgba:${path}`];
      const result = mode === "sync" ? runMagickCliSync(args, files)
        : await runMagickCli(args, mode === "retained" ? {filesystem: fs, cwd: "/"} : files);
      expect(result).toMatchObject({exitCode: 0, stderr: ""});
    }
    const before = mode === "retained" ? await readFuseFile(fs, "/before") : files.get("/before")!;
    const after = mode === "retained" ? await readFuseFile(fs, "/after") : files.get("/after")!;
    expect(after).not.toEqual(before);
  });
}

for (const mode of ["command", "sync", "buffered", "retained"] as const) {
  it.each(["rgba", "png"])(`quantizes interpolated TIFF palettes through ${mode} to %s`, async format => {
    const bytes = new Uint8Array(original);
    for (let i = 0; i < 600; i++) bytes[2060 + i] = i % 256;
    const outputs: Uint8Array[] = [];
    for (const operations of [
      ["-resize", "90x60!"],
      ["-resize", "90x60!", "-type", "Palette"],
      ["-resize", "90x60!", "-type", "TrueColor", "-type", "Palette"],
      ["-resize", "90x60!", "-colors", "256"],
      ["-filter", "point", "-resize", "90x60!"],
      ["-filter", "point", "-resize", "90x60!", "-type", "Palette"]
    ]) {
      const files = new Map([["/in.tif", bytes]]), fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/in.tif", bytes);
      const args = ["/in.tif", ...operations, ...(format === "rgba" ? ["-depth", "16"] : []), `${format}:/out`];
      const argumentValues = createCommandArguments(args);
      let stderr = "";
      const result = mode === "command" ? await createMagickCommand().execute({
        command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: {async write() {}}, stderr: {async write(chunk) {stderr += new TextDecoder().decode(chunk);}}
      }) : mode === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, mode === "retained" ? {filesystem: fs, cwd: "/"} : files);
      expect(result.exitCode).toBe(0);
      expect("stderr" in result ? result.stderr : stderr).toBe("");
      const output = mode === "command" || mode === "retained" ? await readFuseFile(fs, "/out") : files.get("/out")!;
      const samples = format === "rgba" ? output : decodeImage(output).data;
      const pixelBytes = format === "rgba" ? 8 : 4;
      outputs.push(samples);
      const colors = new Set<string>();
      for (let i = 0; i < samples.length; i += pixelBytes) colors.add(Array.from(samples.subarray(i, i + pixelBytes)).join(","));
      if (outputs.length === 1) expect(colors.size).toBeGreaterThan(256);
      else expect(colors.size).toBe(outputs.length >= 5 ? 254 : 255);
      if (format === "png" && outputs.length === 2) expect(output[25]).toBe(3);
    }
    expect(outputs[4]).toEqual(outputs[5]);
    expect(bytes).toEqual(new Uint8Array(original).map((value, index) => index >= 2060 ? (index - 2060) % 256 : value));
  });
}
